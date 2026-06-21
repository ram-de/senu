import type { PayoutState } from "../repos.js";

/**
 * Payout provider seam (ARCHITECTURE.md A3 #3 / A6 / build #4 — the money-OUT
 * engine). Participant cash-out is a RazorpayX *Payout* to a UPI fund account —
 * NOT Razorpay Route (#9). Payout is an async state machine
 *   created → processing → paid | failed | reversed
 * where the terminal states arrive asynchronously (webhook + reconciler), NOT
 * synchronously on `createPayout`. The "paid the moment you finish" promise
 * resolves on UTR, not on completion.
 *
 * This is a SEAM: no real network lives in this package. `DevPayoutProvider` is
 * a deterministic, no-network mock that drives the state machine for tests;
 * `RazorpayXPayoutProvider` is the real client, wired only at the app edge with
 * env creds. A6: the provider idempotency key is ALWAYS the completion token, so
 * a retry/replay never creates a second provider-side payout.
 */

export interface CreatePayoutInput {
  /**
   * A6 — the completion token, sent to the provider as its idempotency key
   * (Razorpay `X-Payout-Idempotency` header). Same key ⇒ same provider payout,
   * so a retry never double-pays.
   */
  idempotencyKey: string;
  /** Money is ALWAYS integer paise (A3 / money.ts). Never a float. */
  amountPaise: bigint;
  /**
   * Opaque reference to the participant's destination fund account (a RazorpayX
   * `fund_account_id` for the real provider; ignored by the dev provider). The
   * raw VPA is never persisted (A7), so the fund account is resolved at the edge
   * and passed here as an already-created provider handle.
   */
  fundAccountRef: string;
  currency?: string;
  /** A human-readable payout reference (e.g. the payout id) for reconciliation. */
  reference?: string;
}

export interface CreatePayoutResult {
  /** The provider-side payout id; persisted on our row so the reconciler can poll it. */
  providerRef: string;
  /** The state the provider reports immediately after creation. */
  state: PayoutState;
}

export interface GetPayoutResult {
  state: PayoutState;
  /** The bank UTR, present once the provider reports `paid`. */
  utr: string | null;
}

/**
 * The payout provider seam. Two methods only:
 *  - `createPayout` is idempotent on the completion token (A6).
 *  - `getPayout` is the reconciler's poll: read the current provider-side state.
 */
export interface PayoutProvider {
  createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult>;
  getPayout(providerRef: string): Promise<GetPayoutResult>;
}

/**
 * RazorpayX status → our PayoutState mapping (build #4 deviation note). RazorpayX
 * Payout statuses are documented as:
 *   queued · pending · scheduled · processing → our `processing`
 *   processed                                 → our `paid`     (carries the UTR)
 *   reversed                                  → our `reversed`
 *   cancelled · rejected · failed             → our `failed`
 * `created`/`approved` are our internal pre-provider states and never come back
 * from RazorpayX. An unknown status is mapped to `processing` (safe: keeps the
 * payout in-flight for the reconciler rather than prematurely terminalizing it).
 */
export function mapRazorpayXStatus(status: string): PayoutState {
  switch (status) {
    case "processed":
      return "paid";
    case "reversed":
      return "reversed";
    case "cancelled":
    case "rejected":
    case "failed":
      return "failed";
    case "queued":
    case "pending":
    case "scheduled":
    case "processing":
      return "processing";
    default:
      return "processing";
  }
}

/**
 * Deterministic, no-network dev/test provider. `createPayout` records the payout
 * keyed by its idempotency key (A6: same key ⇒ same providerRef, never a second
 * payout) and starts it in `processing`. Tests drive terminal states explicitly
 * via `markPaid` / `markFailed` / `markReversed`, then the webhook/reconciler
 * advances our row. No timers, no randomness — fully deterministic.
 */
export class DevPayoutProvider implements PayoutProvider {
  private readonly byKey = new Map<string, { providerRef: string }>();
  private readonly byRef = new Map<string, GetPayoutResult>();
  private readonly createCallsByKey = new Map<string, number>();
  private seq = 0;

  // eslint-disable-next-line @typescript-eslint/require-await
  async createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult> {
    this.createCallsByKey.set(
      input.idempotencyKey,
      (this.createCallsByKey.get(input.idempotencyKey) ?? 0) + 1,
    );

    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) {
      const current = this.byRef.get(existing.providerRef);
      return { providerRef: existing.providerRef, state: current?.state ?? "processing" };
    }

    const providerRef = `pout_dev_${++this.seq}`;
    this.byKey.set(input.idempotencyKey, { providerRef });
    this.byRef.set(providerRef, { state: "processing", utr: null });
    return { providerRef, state: "processing" };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getPayout(providerRef: string): Promise<GetPayoutResult> {
    const current = this.byRef.get(providerRef);
    if (!current) throw new Error(`unknown providerRef ${providerRef}`);
    return { ...current };
  }

  // ---- deterministic test/recon drivers --------------------------------

  /** How many times `createPayout` was called for a given idempotency key. */
  createCalls(idempotencyKey: string): number {
    return this.createCallsByKey.get(idempotencyKey) ?? 0;
  }

  markPaid(providerRef: string, utr = `UTR_DEV_${providerRef}`): void {
    this.byRef.set(providerRef, { state: "paid", utr });
  }

  markFailed(providerRef: string): void {
    this.byRef.set(providerRef, { state: "failed", utr: null });
  }

  markReversed(providerRef: string): void {
    this.byRef.set(providerRef, { state: "reversed", utr: null });
  }
}

export interface RazorpayXPayoutConfig {
  keyId: string;
  keySecret: string;
  /** The source RazorpayX account number (RAZORPAYX_ACCOUNT_NUMBER) money leaves. */
  accountNumber: string;
  /** UPI payout mode. RazorpayX uses "UPI" for VPA fund accounts. */
  mode?: string;
  /** API base; injectable for tests. Defaults to RazorpayX production. */
  baseUrl?: string;
  /** Injectable for tests — defaults to global fetch. NO socket in unit tests. */
  fetchImpl?: typeof fetch;
}

/**
 * Real RazorpayX Payouts client (wired only at the app edge with env creds).
 *
 * A6 — the completion token rides as the `X-Payout-Idempotency` header so a
 * retried `createPayout` returns the SAME provider payout instead of creating a
 * second one. Auth is HTTP Basic (keyId:keySecret). Amounts are integer paise.
 * Status mapping is `mapRazorpayXStatus`.
 *
 * No network is exercised in this package's tests: `fetchImpl` is injectable.
 */
export class RazorpayXPayoutProvider implements PayoutProvider {
  private readonly cfg: Required<Omit<RazorpayXPayoutConfig, "fetchImpl">> & {
    fetchImpl: typeof fetch;
  };

  constructor(config: RazorpayXPayoutConfig) {
    this.cfg = {
      keyId: config.keyId,
      keySecret: config.keySecret,
      accountNumber: config.accountNumber,
      mode: config.mode ?? "UPI",
      baseUrl: config.baseUrl ?? "https://api.razorpay.com/v1",
      fetchImpl: config.fetchImpl ?? fetch,
    };
  }

  private authHeader(): string {
    const basic = Buffer.from(
      `${this.cfg.keyId}:${this.cfg.keySecret}`,
    ).toString("base64");
    return `Basic ${basic}`;
  }

  async createPayout(input: CreatePayoutInput): Promise<CreatePayoutResult> {
    const body = {
      account_number: this.cfg.accountNumber,
      fund_account_id: input.fundAccountRef,
      // RazorpayX amounts are in paise already (integer). A3.
      amount: Number(input.amountPaise),
      currency: input.currency ?? "INR",
      mode: this.cfg.mode,
      purpose: "payout",
      queue_if_low_balance: true,
      reference_id: input.reference ?? input.idempotencyKey,
    };

    const res = await this.cfg.fetchImpl(`${this.cfg.baseUrl}/payouts`, {
      method: "POST",
      headers: {
        Authorization: this.authHeader(),
        "Content-Type": "application/json",
        // A6: completion token ⇒ provider idempotency key (never double-pay).
        "X-Payout-Idempotency": input.idempotencyKey,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `RazorpayX createPayout failed (${res.status}): ${detail.slice(0, 300)}`,
      );
    }

    const json = (await res.json()) as { id?: string; status?: string };
    if (!json.id || !json.status) {
      throw new Error("RazorpayX createPayout returned no id/status");
    }
    return { providerRef: json.id, state: mapRazorpayXStatus(json.status) };
  }

  async getPayout(providerRef: string): Promise<GetPayoutResult> {
    const res = await this.cfg.fetchImpl(
      `${this.cfg.baseUrl}/payouts/${providerRef}`,
      {
        method: "GET",
        headers: { Authorization: this.authHeader() },
      },
    );

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `RazorpayX getPayout failed (${res.status}): ${detail.slice(0, 300)}`,
      );
    }

    const json = (await res.json()) as { status?: string; utr?: string | null };
    if (!json.status) throw new Error("RazorpayX getPayout returned no status");
    return {
      state: mapRazorpayXStatus(json.status),
      utr: json.utr ?? null,
    };
  }
}

/**
 * Select the payout provider from the environment. `SENU_PAYOUT_PROVIDER=razorpayx`
 * uses the live client (requires RAZORPAYX_KEY_ID / RAZORPAYX_KEY_SECRET /
 * RAZORPAYX_ACCOUNT_NUMBER); anything else (default) uses the deterministic dev
 * provider. In production the dev provider is REFUSED — a missing real cred is a
 * hard failure, never a silent fall-through to a no-op payout (mirrors the build
 * #2 `requireSecret` pattern: real money must never run on the dev seam in prod).
 */
export function selectPayoutProvider(
  env: Record<string, string | undefined> = process.env,
): PayoutProvider {
  const isProd = env.NODE_ENV === "production";

  if (env.SENU_PAYOUT_PROVIDER === "razorpayx") {
    const keyId = env.RAZORPAYX_KEY_ID;
    const keySecret = env.RAZORPAYX_KEY_SECRET;
    const accountNumber = env.RAZORPAYX_ACCOUNT_NUMBER;
    if (!keyId || !keySecret || !accountNumber) {
      throw new Error(
        "SENU_PAYOUT_PROVIDER=razorpayx requires RAZORPAYX_KEY_ID, RAZORPAYX_KEY_SECRET, RAZORPAYX_ACCOUNT_NUMBER",
      );
    }
    const cfg: RazorpayXPayoutConfig = { keyId, keySecret, accountNumber };
    if (env.RAZORPAYX_BASE_URL) cfg.baseUrl = env.RAZORPAYX_BASE_URL;
    return new RazorpayXPayoutProvider(cfg);
  }

  if (isProd) {
    // Real money must never run on the dev seam in production (build #2 rule).
    throw new Error(
      "SENU_PAYOUT_PROVIDER must be 'razorpayx' in production (refusing the dev payout seam — no insecure fallback)",
    );
  }

  return new DevPayoutProvider();
}
