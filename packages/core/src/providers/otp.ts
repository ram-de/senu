import type { OtpProvider } from "../otp.js";

/**
 * OTP provider implementations (ARCHITECTURE.md A2). The seam is `OtpProvider`
 * from `../otp.ts`; this module supplies the two concrete providers and an env
 * selector. NO real network is ever exercised in tests — `DevOtpProvider` records
 * the code in memory, and `WhatsAppOtpProvider`'s `fetch` is injectable so a fake
 * captures the request without a socket.
 */

/** Dev/test provider: records the last code per phone, sends nothing. */
export class DevOtpProvider implements OtpProvider {
  /** phoneE164 → last code sent. Inspect in dev or tests. */
  readonly sent = new Map<string, string>();
  /** Full ordered log of (phone, code) sends. */
  readonly log: Array<{ phoneE164: string; code: string }> = [];

  // eslint-disable-next-line @typescript-eslint/require-await
  async send(phoneE164: string, code: string): Promise<void> {
    this.sent.set(phoneE164, code);
    this.log.push({ phoneE164, code });
  }

  /** Convenience for the dev API: the code most recently sent to a phone. */
  lastCodeFor(phoneE164: string): string | undefined {
    return this.sent.get(phoneE164);
  }
}

export interface WhatsAppOtpConfig {
  /** Meta WhatsApp Cloud API access token (env: WHATSAPP_TOKEN). */
  token: string;
  /** WhatsApp Business phone-number id (env: WHATSAPP_PHONE_ID). */
  phoneNumberId: string;
  /** Approved authentication-template name (env: WHATSAPP_TEMPLATE). */
  templateName: string;
  /** Template locale; WhatsApp auth templates are per-locale. Defaults en. */
  languageCode?: string;
  /** Graph API version. Defaults to a current stable version. */
  graphVersion?: string;
  /** Injectable for tests — defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Meta WhatsApp Cloud API provider — sends the OTP via an approved
 * authentication template. The code rides as the template body parameter AND the
 * one-time-password button parameter (Meta's auth-template contract). Throws on a
 * non-2xx response so `requestOtp` surfaces a delivery failure rather than
 * silently "sending" nothing.
 */
export class WhatsAppOtpProvider implements OtpProvider {
  private readonly cfg: Required<
    Omit<WhatsAppOtpConfig, "fetchImpl">
  > & { fetchImpl: typeof fetch };

  constructor(config: WhatsAppOtpConfig) {
    this.cfg = {
      token: config.token,
      phoneNumberId: config.phoneNumberId,
      templateName: config.templateName,
      languageCode: config.languageCode ?? "en",
      graphVersion: config.graphVersion ?? "v21.0",
      fetchImpl: config.fetchImpl ?? fetch,
    };
  }

  async send(phoneE164: string, code: string): Promise<void> {
    const url = `https://graph.facebook.com/${this.cfg.graphVersion}/${this.cfg.phoneNumberId}/messages`;
    // WhatsApp wants the bare number (no leading "+").
    const to = phoneE164.replace(/^\+/, "");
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
            parameters: [{ type: "text", text: code }],
          },
          {
            type: "button",
            sub_type: "url",
            index: "0",
            parameters: [{ type: "text", text: code }],
          },
        ],
      },
    };

    const res = await this.cfg.fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(
        `WhatsApp OTP send failed (${res.status}): ${detail.slice(0, 300)}`,
      );
    }
  }
}

/**
 * Select a provider from the environment. `SENU_OTP_PROVIDER=whatsapp` uses the
 * live WhatsApp client (requires WHATSAPP_* env); anything else (default) uses the
 * dev provider. Returning the dev instance lets a dev-only endpoint read the code.
 */
export function selectOtpProvider(
  env: Record<string, string | undefined> = process.env,
): OtpProvider {
  if (env.SENU_OTP_PROVIDER === "whatsapp") {
    const token = env.WHATSAPP_TOKEN;
    const phoneNumberId = env.WHATSAPP_PHONE_ID;
    const templateName = env.WHATSAPP_TEMPLATE;
    if (!token || !phoneNumberId || !templateName) {
      throw new Error(
        "SENU_OTP_PROVIDER=whatsapp requires WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_TEMPLATE",
      );
    }
    const cfg: WhatsAppOtpConfig = { token, phoneNumberId, templateName };
    if (env.WHATSAPP_TEMPLATE_LANG) cfg.languageCode = env.WHATSAPP_TEMPLATE_LANG;
    return new WhatsAppOtpProvider(cfg);
  }
  return new DevOtpProvider();
}
