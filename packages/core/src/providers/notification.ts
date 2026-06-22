import type {
  NewStudyAlertInput,
  NewStudyAlertResult,
  NotificationProvider,
} from "../notification.js";

/**
 * Notification provider implementations (build #8). The seam is
 * `NotificationProvider` from `../notification.ts`; this module supplies the two
 * concrete providers and an env selector — exactly mirroring `providers/otp.ts`.
 *
 * NO real network is ever exercised in tests: `DevNotificationProvider` records
 * sends in memory, and `WhatsAppNotificationProvider`'s `fetch` is injectable so a
 * fake captures the request without a socket. The real provider is DORMANT until
 * creds are configured — it THROWS at construction (via the selector) when they
 * are absent, so prod can never half-send.
 *
 * The decrypted phone number is NEVER logged by either provider.
 */

/** Dev/test provider: records the alerts it "sent" in memory, sends nothing. */
export class DevNotificationProvider implements NotificationProvider {
  /** Full ordered log of attempted alert sends (inspect in dev or tests). */
  readonly sent: Array<{ toE164: string; studyTitle: string }> = [];
  private seq = 0;

  // eslint-disable-next-line @typescript-eslint/require-await
  async sendNewStudyAlert(
    input: NewStudyAlertInput,
  ): Promise<NewStudyAlertResult> {
    this.sent.push({ toE164: input.toE164, studyTitle: input.studyTitle });
    return { ok: true, providerRef: `dev_alert_${++this.seq}` };
  }
}

export interface WhatsAppNotificationConfig {
  /** Meta WhatsApp Cloud API access token (env: WHATSAPP_TOKEN). */
  token: string;
  /** WhatsApp Business phone-number id (env: WHATSAPP_PHONE_ID). */
  phoneNumberId: string;
  /** Approved "new study available" template name (env: WHATSAPP_ALERT_TEMPLATE). */
  templateName: string;
  /** Template locale; WhatsApp templates are per-locale. Defaults en. */
  languageCode?: string;
  /** Graph API version. Defaults to a current stable version. */
  graphVersion?: string;
  /** Injectable for tests — defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /**
   * Per-send timeout (ms). MUST be comfortably shorter than the outbox claim
   * lease (`NOTIFICATION_CLAIM_LEASE_MS`, 10 min): a send is aborted long before
   * its claim could expire, so another drain can never reclaim a row whose send
   * is still in flight and double-send it (build #8 P0). Defaults to 30s.
   */
  timeoutMs?: number;
}

/**
 * Meta WhatsApp Cloud API provider for the "new study available" alert — DORMANT
 * in Phase 1. Sends via the APPROVED utility/marketing template (NOT the OTP auth
 * template), with the study title as the body parameter. Returns `ok:false` with
 * an error string on a non-2xx response (the outbox marks the row `failed` +
 * bumps attempts) rather than throwing, so one bad send never crashes the drain.
 *
 * It is constructed only when creds are present (`selectNotificationProvider`);
 * the "not configured" hard-fail lives in the selector so prod can't half-send.
 */
/** Default per-send timeout — 30s, far below the 10-min claim lease (P0). */
export const WHATSAPP_SEND_TIMEOUT_MS = 30 * 1000;

export class WhatsAppNotificationProvider implements NotificationProvider {
  private readonly cfg: Required<
    Omit<WhatsAppNotificationConfig, "fetchImpl">
  > & { fetchImpl: typeof fetch };

  constructor(config: WhatsAppNotificationConfig) {
    if (!config.token || !config.phoneNumberId || !config.templateName) {
      // Defense in depth: never construct a half-configured live sender.
      throw new Error(
        "WhatsAppNotificationProvider not configured (WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_ALERT_TEMPLATE required)",
      );
    }
    this.cfg = {
      token: config.token,
      phoneNumberId: config.phoneNumberId,
      templateName: config.templateName,
      languageCode: config.languageCode ?? "en",
      graphVersion: config.graphVersion ?? "v21.0",
      timeoutMs: config.timeoutMs ?? WHATSAPP_SEND_TIMEOUT_MS,
      fetchImpl: config.fetchImpl ?? fetch,
    };
  }

  async sendNewStudyAlert(
    input: NewStudyAlertInput,
  ): Promise<NewStudyAlertResult> {
    const url = `https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`;
    // WhatsApp wants the bare number (no leading "+").
    const to = input.toE164.replace(/^\+/, "");
    const body = {
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: this.cfg.templateName,
        language: { code: this.cfg.languageCode },
        components: [
          {
            type: "body",
            parameters: [{ type: "text", text: input.studyTitle }],
          },
        ],
      },
    };

    try {
      const res = await this.cfg.fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.cfg.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        // Abort a stuck send well before the claim lease could expire (P0): a
        // reclaim must never race a still-in-flight send.
        signal: AbortSignal.timeout(this.cfg.timeoutMs),
      });

      if (!res.ok) {
        // Record ONLY the HTTP status — NEVER the response body (build #8 P1c).
        // Meta/a proxy can echo the recipient number in an error body; persisting
        // it would turn decrypted phone PII into durable DB state (`last_error`).
        // Drain the body so the socket frees, then discard it.
        await res.text().catch(() => "");
        return {
          ok: false,
          error: `WhatsApp alert send failed (HTTP ${res.status})`,
        };
      }

      const json = (await res
        .json()
        .catch(() => ({}))) as { messages?: Array<{ id?: string }> };
      const providerRef = json.messages?.[0]?.id;
      return providerRef ? { ok: true, providerRef } : { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: `WhatsApp alert send error: ${err instanceof Error ? err.message : "unknown"}`,
      };
    }
  }
}

/**
 * Select a notification provider from the environment — EXACTLY like
 * `selectOtpProvider`. The live WhatsApp client is chosen when its creds are
 * present (WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_ALERT_TEMPLATE); anything
 * else (the default) returns the dev provider. When `SENU_NOTIFY_PROVIDER=whatsapp`
 * is set explicitly but a cred is missing, we HARD-FAIL rather than silently fall
 * back to the no-op dev seam (so prod can't half-send).
 */
export function selectNotificationProvider(
  env: Record<string, string | undefined> = process.env,
): NotificationProvider {
  const token = env.WHATSAPP_TOKEN;
  const phoneNumberId = env.WHATSAPP_PHONE_ID;
  const templateName = env.WHATSAPP_ALERT_TEMPLATE;
  const forced = env.SENU_NOTIFY_PROVIDER === "whatsapp";
  const hasCreds = Boolean(token && phoneNumberId && templateName);

  if (forced && !hasCreds) {
    throw new Error(
      "SENU_NOTIFY_PROVIDER=whatsapp requires WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_ALERT_TEMPLATE",
    );
  }

  // FAIL CLOSED in production (build #8 P1b): never silently fall back to the
  // no-op Dev provider in prod — that would mark alert rows `sent` while sending
  // NOTHING (and the Dev provider holds plaintext numbers in memory). Prod must
  // either have real WhatsApp creds or EXPLICITLY opt into dev via
  // SENU_NOTIFY_PROVIDER=dev (e.g. a smoke box). Dev/test default to Dev.
  if (env.NODE_ENV === "production" && !hasCreds) {
    if (env.SENU_NOTIFY_PROVIDER !== "dev") {
      throw new Error(
        "notification provider not configured in production: set WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_ALERT_TEMPLATE (or SENU_NOTIFY_PROVIDER=dev to explicitly no-op)",
      );
    }
  }

  if (hasCreds) {
    const cfg: WhatsAppNotificationConfig = {
      token: token!,
      phoneNumberId: phoneNumberId!,
      templateName: templateName!,
    };
    if (env.WHATSAPP_TEMPLATE_LANG) cfg.languageCode = env.WHATSAPP_TEMPLATE_LANG;
    return new WhatsAppNotificationProvider(cfg);
  }

  return new DevNotificationProvider();
}
