import { describe, expect, it, vi } from "vitest";
import {
  DevOtpProvider,
  WhatsAppOtpProvider,
  selectOtpProvider,
} from "../src/index.js";

describe("DevOtpProvider", () => {
  it("records the code and sends no network", async () => {
    const p = new DevOtpProvider();
    await p.send("+919876543210", "424242");
    expect(p.lastCodeFor("+919876543210")).toBe("424242");
    expect(p.log).toEqual([{ phoneE164: "+919876543210", code: "424242" }]);
  });
});

describe("WhatsAppOtpProvider (injected fetch — no real network)", () => {
  it("POSTs the auth-template with the code, no '+' in the recipient", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const p = new WhatsAppOtpProvider({
      token: "TKN",
      phoneNumberId: "PID",
      templateName: "senu_otp",
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    await p.send("+919876543210", "135790");

    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toContain("/PID/messages");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.to).toBe("919876543210"); // no leading +
    expect(body.template.name).toBe("senu_otp");
    expect(JSON.stringify(body)).toContain("135790");
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: "Bearer TKN",
    });
  });

  it("throws on a non-2xx response", async () => {
    const fetchImpl = vi.fn(
      async () => new Response("bad", { status: 401 }),
    ) as unknown as typeof fetch;
    const p = new WhatsAppOtpProvider({
      token: "TKN",
      phoneNumberId: "PID",
      templateName: "senu_otp",
      fetchImpl,
    });
    await expect(p.send("+919876543210", "000000")).rejects.toThrow(/401/);
  });
});

describe("selectOtpProvider", () => {
  it("defaults to DevOtpProvider", () => {
    expect(selectOtpProvider({})).toBeInstanceOf(DevOtpProvider);
  });
  it("selects WhatsApp when configured", () => {
    const p = selectOtpProvider({
      SENU_OTP_PROVIDER: "whatsapp",
      WHATSAPP_TOKEN: "t",
      WHATSAPP_PHONE_ID: "pid",
      WHATSAPP_TEMPLATE: "senu_otp",
    });
    expect(p).toBeInstanceOf(WhatsAppOtpProvider);
  });
  it("throws if WhatsApp is selected without creds", () => {
    expect(() =>
      selectOtpProvider({ SENU_OTP_PROVIDER: "whatsapp" }),
    ).toThrow();
  });
});
