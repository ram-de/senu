import { describe, expect, it, vi } from "vitest";
import {
  DevNotificationProvider,
  WhatsAppNotificationProvider,
  selectNotificationProvider,
} from "../src/index.js";

describe("DevNotificationProvider", () => {
  it("records the alert and sends no network", async () => {
    const p = new DevNotificationProvider();
    const res = await p.sendNewStudyAlert({
      toE164: "+919876543210",
      studyTitle: "Split the Loot",
    });
    expect(res.ok).toBe(true);
    expect(p.sent).toEqual([
      { toE164: "+919876543210", studyTitle: "Split the Loot" },
    ]);
  });
});

describe("WhatsAppNotificationProvider (injected fetch — no real network)", () => {
  it("POSTs the alert template with the study title, no '+' in the recipient", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), {
          status: 200,
        }),
    );
    const p = new WhatsAppNotificationProvider({
      token: "TKN",
      phoneNumberId: "PID",
      templateName: "new_study_available",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const res = await p.sendNewStudyAlert({
      toE164: "+919876543210",
      studyTitle: "Split the Loot",
    });

    expect(res).toEqual({ ok: true, providerRef: "wamid.X" });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toContain("/PID/messages");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.to).toBe("919876543210"); // no leading +
    expect(body.template.name).toBe("new_study_available");
    expect(JSON.stringify(body)).toContain("Split the Loot");
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: "Bearer TKN",
    });
  });

  it("returns ok:false with STATUS ONLY on a non-2xx — body (which can echo the number) is never surfaced (P1c)", async () => {
    // Meta error bodies can echo the recipient number; the provider must NOT put
    // the response body into the error (it lands in `last_error`).
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ error: { message: "bad recipient 919876543210" } }),
          { status: 400 },
        ),
    ) as unknown as typeof fetch;
    const p = new WhatsAppNotificationProvider({
      token: "TKN",
      phoneNumberId: "PID",
      templateName: "new_study_available",
      fetchImpl,
    });
    const res = await p.sendNewStudyAlert({
      toE164: "+919876543210",
      studyTitle: "X",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("400");
      // Neither the phone number NOR the echoed response body leaks into the error.
      expect(res.error).not.toContain("9876543210");
      expect(res.error).not.toContain("bad recipient");
    }
  });
});

describe("selectNotificationProvider", () => {
  it("defaults to DevNotificationProvider (no creds, non-prod)", () => {
    expect(selectNotificationProvider({})).toBeInstanceOf(
      DevNotificationProvider,
    );
  });

  it("selects the WhatsApp provider when its creds are present", () => {
    const p = selectNotificationProvider({
      WHATSAPP_TOKEN: "t",
      WHATSAPP_PHONE_ID: "pid",
      WHATSAPP_ALERT_TEMPLATE: "new_study_available",
    });
    expect(p).toBeInstanceOf(WhatsAppNotificationProvider);
  });

  it("HARD-FAILS when forced to whatsapp without creds (prod can't half-send)", () => {
    expect(() =>
      selectNotificationProvider({ SENU_NOTIFY_PROVIDER: "whatsapp" }),
    ).toThrow();
  });

  it("FAILS CLOSED in production when no creds are configured (P1b — never silent no-op)", () => {
    expect(() =>
      selectNotificationProvider({ NODE_ENV: "production" }),
    ).toThrow();
  });

  it("allows an EXPLICIT dev no-op in production via SENU_NOTIFY_PROVIDER=dev (P1b)", () => {
    expect(
      selectNotificationProvider({
        NODE_ENV: "production",
        SENU_NOTIFY_PROVIDER: "dev",
      }),
    ).toBeInstanceOf(DevNotificationProvider);
  });
});
