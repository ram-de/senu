import { describe, expect, it } from "vitest";
import {
  type AdminAdmissionStore,
  type WaitlistRow,
  getAdmissionSettings,
  getWaitlist,
  promoteWaitlisted,
  setAdmissionCap,
  setAutoAdmit,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// In-memory AdminAdmissionStore mirroring the DB store's atomic semantics.
// ---------------------------------------------------------------------------

interface Row {
  participantId: string;
  status: "admitted" | "waitlisted";
  createdAt: Date;
  college: string | null;
}

class FakeAdminStore implements AdminAdmissionStore {
  cap = 200;
  autoAdmit = false;
  rows: Row[] = [];

  async getSettings() {
    return { participantCap: this.cap, autoAdmitEnabled: this.autoAdmit };
  }
  async setParticipantCap(cap: number) {
    this.cap = cap;
  }
  async setAutoAdmit(enabled: boolean, now: Date) {
    this.autoAdmit = enabled;
    if (!enabled) return { drained: 0 };
    // Drain: promote ALL waitlisted → admitted, FIFO (createdAt order).
    const waitlisted = this.rows
      .filter((r) => r.status === "waitlisted")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    for (const r of waitlisted) {
      r.status = "admitted";
    }
    void now;
    return { drained: waitlisted.length };
  }
  async countWaitlisted() {
    return this.rows.filter((r) => r.status === "waitlisted").length;
  }
  async listWaitlist(limit = 500): Promise<WaitlistRow[]> {
    return this.rows
      .filter((r) => r.status === "waitlisted")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, limit)
      .map((r, i) => ({
        participantId: r.participantId,
        maskedPhone: `#${r.participantId}`,
        college: r.college,
        collegeType: null,
        city: null,
        createdAt: r.createdAt,
        position: i + 1,
      }));
  }
  async promoteOne(participantId: string) {
    const row = this.rows.find((r) => r.participantId === participantId);
    if (!row) return { promoted: false as const, reason: "not_found" as const };
    if (row.status === "admitted") {
      return { promoted: false as const, reason: "already_admitted" as const };
    }
    row.status = "admitted";
    return { promoted: true as const };
  }
}

function seedWaitlist(store: FakeAdminStore, n: number) {
  for (let i = 0; i < n; i++) {
    store.rows.push({
      participantId: `w${i}`,
      status: "waitlisted",
      createdAt: new Date(1000 + i),
      college: `College ${i}`,
    });
  }
}

// ---------------------------------------------------------------------------

describe("getAdmissionSettings", () => {
  it("reads the live cap + auto-admit", async () => {
    const store = new FakeAdminStore();
    store.cap = 150;
    store.autoAdmit = true;
    const s = await getAdmissionSettings({ store });
    expect(s).toEqual({ participantCap: 150, autoAdmitEnabled: true });
  });
});

describe("setAdmissionCap", () => {
  it("persists a valid non-negative integer cap", async () => {
    const store = new FakeAdminStore();
    const res = await setAdmissionCap(42, { store });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.cap).toBe(42);
    expect(store.cap).toBe(42);
  });
  it("rejects a negative or non-integer cap without writing", async () => {
    const store = new FakeAdminStore();
    expect((await setAdmissionCap(-1, { store })).ok).toBe(false);
    expect((await setAdmissionCap(3.5, { store })).ok).toBe(false);
    expect(store.cap).toBe(200); // unchanged default
  });
});

describe("getWaitlist", () => {
  it("returns the count + the FIFO list with 1-based positions", async () => {
    const store = new FakeAdminStore();
    seedWaitlist(store, 3);
    const { count, rows } = await getWaitlist({ store });
    expect(count).toBe(3);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3]);
    expect(rows[0]!.participantId).toBe("w0"); // oldest signup first
  });
});

describe("promoteWaitlisted (manual concierge admit)", () => {
  it("promotes ONE waitlisted participant → admitted", async () => {
    const store = new FakeAdminStore();
    seedWaitlist(store, 3);
    const res = await promoteWaitlisted("w1", { store });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.status).toBe("admitted");
    expect(store.rows.find((r) => r.participantId === "w1")!.status).toBe(
      "admitted",
    );
    // The other two stay waitlisted — promotion is one-at-a-time.
    expect(await store.countWaitlisted()).toBe(2);
  });

  it("is idempotent — re-promoting an admitted row is a clean no-op", async () => {
    const store = new FakeAdminStore();
    seedWaitlist(store, 1);
    await promoteWaitlisted("w0", { store });
    const again = await promoteWaitlisted("w0", { store });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.reason).toBe("already_admitted");
  });

  it("reports not_found for an unknown participant", async () => {
    const store = new FakeAdminStore();
    const res = await promoteWaitlisted("nobody", { store });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toBe("not_found");
  });
});

describe("setAutoAdmit — OFF vs ON, and draining the waitlist on flip-ON", () => {
  it("turning OFF enforces concierge (no drain)", async () => {
    const store = new FakeAdminStore();
    store.autoAdmit = true;
    seedWaitlist(store, 4);
    const res = await setAutoAdmit(false, { store });
    expect(res.autoAdmitEnabled).toBe(false);
    expect(res.drained).toBe(0);
    expect(await store.countWaitlisted()).toBe(4); // untouched
  });

  it("turning ON drains the ENTIRE existing waitlist (FIFO), reporting the count", async () => {
    const store = new FakeAdminStore();
    seedWaitlist(store, 5);
    const res = await setAutoAdmit(true, { store });
    expect(res.autoAdmitEnabled).toBe(true);
    expect(res.drained).toBe(5);
    expect(await store.countWaitlisted()).toBe(0);
    // Every previously-waitlisted participant is now admitted.
    expect(store.rows.every((r) => r.status === "admitted")).toBe(true);
  });

  it("turning ON with an empty waitlist drains 0 (idempotent)", async () => {
    const store = new FakeAdminStore();
    const res = await setAutoAdmit(true, { store });
    expect(res.drained).toBe(0);
  });
});
