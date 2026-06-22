import { describe, expect, it } from "vitest";
import type { AdminAdmissionStore, WaitlistRow } from "@senu/core";
import {
  handlePromote,
  handleSetAutoAdmit,
  handleSetCap,
} from "./handler.js";

const PARTICIPANT = "11111111-1111-1111-1111-111111111111";

// --- minimal in-memory AdminAdmissionStore fake (no DB) -------------------

interface Row {
  participantId: string;
  status: "admitted" | "waitlisted";
  createdAt: Date;
}

function fakeStore(
  seed: { rows?: Row[]; cap?: number; autoAdmit?: boolean } = {},
): AdminAdmissionStore & { rows: Row[]; cap: number; autoAdmit: boolean } {
  const rows = seed.rows ?? [];
  const state = { rows, cap: seed.cap ?? 200, autoAdmit: seed.autoAdmit ?? false };
  return {
    rows: state.rows,
    get cap() {
      return state.cap;
    },
    get autoAdmit() {
      return state.autoAdmit;
    },
    async getSettings() {
      return { participantCap: state.cap, autoAdmitEnabled: state.autoAdmit };
    },
    async setParticipantCap(cap: number) {
      state.cap = cap;
    },
    async setAutoAdmit(enabled: boolean) {
      state.autoAdmit = enabled;
      if (!enabled) return { drained: 0 };
      const w = state.rows.filter((r) => r.status === "waitlisted");
      for (const r of w) r.status = "admitted";
      return { drained: w.length };
    },
    async countWaitlisted() {
      return state.rows.filter((r) => r.status === "waitlisted").length;
    },
    async listWaitlist(): Promise<WaitlistRow[]> {
      return state.rows
        .filter((r) => r.status === "waitlisted")
        .map((r, i) => ({
          participantId: r.participantId,
          maskedPhone: `#${r.participantId.slice(0, 6)}`,
          college: null,
          collegeType: null,
          city: null,
          createdAt: r.createdAt,
          position: i + 1,
        }));
    },
    async promoteOne(participantId: string) {
      const row = state.rows.find((r) => r.participantId === participantId);
      if (!row) return { promoted: false as const, reason: "not_found" as const };
      if (row.status === "admitted") {
        return { promoted: false as const, reason: "already_admitted" as const };
      }
      row.status = "admitted";
      return { promoted: true as const };
    },
  };
}

describe("handlePromote (manual admit)", () => {
  it("promotes a waitlisted participant → 200 promoted:true", async () => {
    const store = fakeStore({
      rows: [{ participantId: PARTICIPANT, status: "waitlisted", createdAt: new Date() }],
    });
    const res = await handlePromote({ participantId: PARTICIPANT }, { store });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, promoted: true });
    expect(store.rows[0]!.status).toBe("admitted");
  });

  it("a double-promote is idempotent → 200 promoted:false", async () => {
    const store = fakeStore({
      rows: [{ participantId: PARTICIPANT, status: "admitted", createdAt: new Date() }],
    });
    const res = await handlePromote({ participantId: PARTICIPANT }, { store });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      promoted: false,
      reason: "already_admitted",
    });
  });

  it("an unknown participant → 404", async () => {
    const store = fakeStore();
    const res = await handlePromote({ participantId: PARTICIPANT }, { store });
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("a non-UUID participantId → 400 invalid", async () => {
    const store = fakeStore();
    const res = await handlePromote({ participantId: "nope" }, { store });
    expect(res.status).toBe(400);
    expect(res.body.ok).toBe(false);
  });
});

describe("handleSetCap", () => {
  it("sets a valid cap → 200", async () => {
    const store = fakeStore();
    const res = await handleSetCap({ cap: 50 }, { store });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, cap: 50 });
    expect(store.cap).toBe(50);
  });

  it("rejects a negative / non-integer cap → 400 (no write)", async () => {
    const store = fakeStore();
    expect((await handleSetCap({ cap: -5 }, { store })).status).toBe(400);
    expect((await handleSetCap({ cap: 1.5 }, { store })).status).toBe(400);
    expect(store.cap).toBe(200);
  });
});

describe("handleSetAutoAdmit", () => {
  it("turning ON drains the waitlist → 200 with drained count", async () => {
    const store = fakeStore({
      rows: [
        { participantId: "a", status: "waitlisted", createdAt: new Date(1) },
        { participantId: "b", status: "waitlisted", createdAt: new Date(2) },
      ],
    });
    const res = await handleSetAutoAdmit({ enabled: true }, { store });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      ok: true,
      autoAdmitEnabled: true,
      drained: 2,
    });
    expect(await store.countWaitlisted()).toBe(0);
  });

  it("turning OFF does not drain → drained 0", async () => {
    const store = fakeStore({
      rows: [{ participantId: "a", status: "waitlisted", createdAt: new Date() }],
      autoAdmit: true,
    });
    const res = await handleSetAutoAdmit({ enabled: false }, { store });
    expect(res.body).toMatchObject({
      ok: true,
      autoAdmitEnabled: false,
      drained: 0,
    });
    expect(await store.countWaitlisted()).toBe(1);
  });

  it("a non-boolean enabled → 400 invalid", async () => {
    const store = fakeStore();
    const res = await handleSetAutoAdmit({ enabled: "yes" }, { store });
    expect(res.status).toBe(400);
  });
});
