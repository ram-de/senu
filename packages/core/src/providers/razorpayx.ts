import type { PayoutState } from "../repos.js";

/**
 * RazorpayX Payouts provider (ARCHITECTURE.md A3 #3, #9). Participant cash-out is
 * RazorpayX *Payouts* to a contact/fund account — NOT Razorpay Route. Payout is an
 * async state machine: created → approved → processing → paid | failed | reversed.
 * The "paid the moment you finish" promise resolves on UTR, not on completion.
 *
 * Interface only here; NO real network anywhere in this package. The live client
 * is injected at the app edge.
 */

export interface CreatePayoutInput {
  /** A6: the completion token, used as the provider idempotency key. */
  idempotencyKey: string;
  participantFundAccountId: string;
  amountPaise: bigint;
  currency?: string;
  reference?: string;
}

export interface ProviderPayout {
  providerPayoutId: string;
  idempotencyKey: string;
  amountPaise: bigint;
  state: PayoutState;
  utr: string | null;
}

export interface RazorpayXClient {
  /** Create a payout. Idempotent on `idempotencyKey`: same key ⇒ same payout. */
  createPayout(input: CreatePayoutInput): Promise<ProviderPayout>;
  /** Fetch current provider-side state (for reconciliation). */
  getPayout(providerPayoutId: string): Promise<ProviderPayout | null>;
}

/**
 * In-memory mock that walks a payout through created → processing → paid. No
 * network. Idempotent on `idempotencyKey`. Use `advance()` in tests/recon to
 * simulate the provider/webhook moving the state machine forward.
 */
export class InMemoryRazorpayX implements RazorpayXClient {
  private readonly byKey = new Map<string, ProviderPayout>();
  private readonly byId = new Map<string, ProviderPayout>();
  private seq = 0;

  async createPayout(input: CreatePayoutInput): Promise<ProviderPayout> {
    const existing = this.byKey.get(input.idempotencyKey);
    if (existing) return { ...existing };

    const providerPayoutId = `pout_mock_${++this.seq}`;
    const payout: ProviderPayout = {
      providerPayoutId,
      idempotencyKey: input.idempotencyKey,
      amountPaise: input.amountPaise,
      state: "created",
      utr: null,
    };
    this.byKey.set(input.idempotencyKey, payout);
    this.byId.set(providerPayoutId, payout);
    return { ...payout };
  }

  async getPayout(providerPayoutId: string): Promise<ProviderPayout | null> {
    const p = this.byId.get(providerPayoutId);
    return p ? { ...p } : null;
  }

  /** Test/recon helper: advance the state machine one step. */
  advance(providerPayoutId: string): ProviderPayout | null {
    const p = this.byId.get(providerPayoutId);
    if (!p) return null;
    const next: Record<PayoutState, PayoutState> = {
      created: "processing",
      processing: "paid",
      approved: "processing",
      paid: "paid",
      failed: "failed",
      reversed: "reversed",
    };
    p.state = next[p.state];
    if (p.state === "paid" && !p.utr) {
      p.utr = `UTR${this.seq}${Date.now()}`;
    }
    return { ...p };
  }

  /** Test helper: force a terminal state (e.g. simulate a failed payout). */
  forceState(providerPayoutId: string, state: PayoutState): void {
    const p = this.byId.get(providerPayoutId);
    if (p) p.state = state;
  }
}
