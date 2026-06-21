import { describe, expect, it } from "vitest";
import {
  S2S_ROUTES,
  SELF_AUTHENTICATED_ROUTES,
  isOperatorGated,
} from "./authPolicy.js";

describe("operator gate policy (build #5)", () => {
  it("gates the operator pages (unauthenticated → blocked)", () => {
    for (const p of [
      "/",
      "/studies",
      "/studies/new",
      "/studies/abc-123",
      "/payouts",
      "/completions",
      "/fraud",
      "/money",
    ]) {
      expect(isOperatorGated(p)).toBe(true);
    }
  });

  it("gates the operator-only APIs", () => {
    for (const p of [
      "/api/operator/studies",
      "/api/operator/reconcile",
      "/api/operator/logout",
    ]) {
      expect(isOperatorGated(p)).toBe(true);
    }
  });

  it("does NOT gate the S2S routes (they carry their own HMAC)", () => {
    expect(S2S_ROUTES).toContain("/api/complete");
    expect(S2S_ROUTES).toContain("/api/payouts/webhook");
    expect(isOperatorGated("/api/complete")).toBe(false);
    expect(isOperatorGated("/api/payouts/webhook")).toBe(false);
  });

  it("does NOT gate the self-authenticated cron reconcile route (own bearer token)", () => {
    // The cron reconcile backbone (#6) carries SENU_RECONCILE_TOKEN; operator-
    // gating it would 401 a token-bearing cron before its own guard ran. The
    // console button uses the session-gated /api/operator/reconcile instead.
    expect(SELF_AUTHENTICATED_ROUTES).toContain("/api/payouts/reconcile");
    expect(isOperatorGated("/api/payouts/reconcile")).toBe(false);
    expect(isOperatorGated("/api/operator/reconcile")).toBe(true);
  });

  it("does NOT gate the login surface or Next internals", () => {
    expect(isOperatorGated("/login")).toBe(false);
    expect(isOperatorGated("/api/operator/login")).toBe(false);
    expect(isOperatorGated("/_next/static/chunk.js")).toBe(false);
    expect(isOperatorGated("/favicon.ico")).toBe(false);
  });
});
