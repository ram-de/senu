import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ALERT_CHANNEL,
  DevNotificationProvider,
  NEW_STUDY_ALERT_TEMPLATE,
  type AlertRecheck,
  type NotificationProvider,
  type NotificationStore,
  type PendingNotification,
  alertPhoneAad,
  drainNotifications,
  encryptPii,
  enqueueNewStudyAlerts,
} from "../src/index.js";

const KEY = randomBytes(32);
const STUDY = "study_1";

interface MemNotification {
  id: string;
  participantId: string;
  studyId: string;
  channel: string;
  template: string;
  state: "pending" | "sending" | "sent" | "failed" | "cancelled";
  attempts: number;
  lastError: string | null;
  sentAt: Date | null;
  claimedAt: Date | null;
  claimToken: string | null;
}

interface MemParticipant {
  id: string;
  alertPhoneE164Enc: string | null;
  acceptedAt: Date | null;
  withdrawnAt: Date | null;
  eighteenPlus: boolean;
}

/** In-memory NotificationStore mirroring the DB semantics (unique dedup + drain). */
class FakeNotificationStore implements NotificationStore {
  rows: MemNotification[] = [];
  participants = new Map<string, MemParticipant>();
  private seq = 0;

  addParticipant(p: MemParticipant) {
    this.participants.set(p.id, p);
  }

  async selectAlertEligibleParticipants(_studyId: string) {
    return [...this.participants.values()]
      .filter(
        (p) =>
          p.alertPhoneE164Enc !== null &&
          p.acceptedAt !== null &&
          p.withdrawnAt === null &&
          p.eighteenPlus,
      )
      .map((p) => ({ participantId: p.id }));
  }

  async insertPendingNotification(input: {
    participantId: string;
    studyId: string;
    channel: string;
    template: string;
  }) {
    // Unique (participant, study, channel) dedup — mirror the DB index.
    const exists = this.rows.some(
      (r) =>
        r.participantId === input.participantId &&
        r.studyId === input.studyId &&
        r.channel === input.channel,
    );
    if (exists) return { created: false };
    this.rows.push({
      id: `notif_${++this.seq}`,
      participantId: input.participantId,
      studyId: input.studyId,
      channel: input.channel,
      template: input.template,
      state: "pending",
      attempts: 0,
      lastError: null,
      sentAt: null,
      claimedAt: null,
      claimToken: null,
    });
    return { created: true };
  }

  async claimNextPendingNotification(
    leaseMs: number,
  ): Promise<PendingNotification | null> {
    // Atomic claim (JS single-thread ⇒ find-and-flip is atomic): a `pending` row
    // or a `sending` row whose lease expired (crashed drain) → `sending`, minting
    // a FRESH token so a stale claimant can't clobber a reclaim (build #8 P0).
    const cutoff = Date.now() - leaseMs;
    const r = this.rows.find(
      (x) =>
        x.state === "pending" ||
        (x.state === "sending" &&
          x.claimedAt !== null &&
          x.claimedAt.getTime() < cutoff),
    );
    if (!r) return null;
    const claimToken = randomUUID();
    r.state = "sending";
    r.claimedAt = new Date();
    r.claimToken = claimToken;
    return {
      id: r.id,
      participantId: r.participantId,
      studyId: r.studyId,
      channel: r.channel,
      template: r.template,
      claimToken,
    };
  }

  async getAlertRecheck(participantId: string): Promise<AlertRecheck | null> {
    const p = this.participants.get(participantId);
    if (!p) return null;
    return {
      hasActiveConsent: p.acceptedAt !== null && p.withdrawnAt === null,
      alertPhoneE164Enc: p.alertPhoneE164Enc,
      eighteenPlus: p.eighteenPlus,
    };
  }

  // Terminal marks are conditional on `sending` AND the claim token — they only
  // land on the row this drain currently holds, so a `cancelled` row is never
  // resurrected and a reclaimed row is never clobbered (build #8 P0).
  async markSent(id: string, claimToken: string) {
    const r = this.rows.find((x) => x.id === id)!;
    if (r.state !== "sending" || r.claimToken !== claimToken) return;
    r.state = "sent";
    r.sentAt = new Date();
  }

  async markFailed(id: string, claimToken: string, error: string) {
    const r = this.rows.find((x) => x.id === id)!;
    if (r.state !== "sending" || r.claimToken !== claimToken) return;
    r.state = "failed";
    r.lastError = error;
    r.attempts += 1;
  }

  async markCancelled(id: string, claimToken: string) {
    const r = this.rows.find((x) => x.id === id)!;
    if (r.state !== "sending" || r.claimToken !== claimToken) return;
    r.state = "cancelled";
  }

  /** Test helper: directly cancel a row regardless of state (simulates a
   * withdrawal cancelling a `pending` row out from under a racing drain). */
  forceCancel(id: string) {
    const r = this.rows.find((x) => x.id === id)!;
    r.state = "cancelled";
  }
}

function optedInParticipant(id: string, phone: string): MemParticipant {
  return {
    id,
    alertPhoneE164Enc: encryptPii(phone, KEY, alertPhoneAad(id)),
    acceptedAt: new Date(),
    withdrawnAt: null,
    eighteenPlus: true,
  };
}

const drainDeps = (store: FakeNotificationStore, provider: NotificationProvider) => ({
  store,
  provider,
  key: KEY,
  getStudyTitle: async (_studyId: string) => "Split the Loot",
});

describe("enqueueNewStudyAlerts — fan-out + dedup (build #8)", () => {
  it("enqueues one pending row per opted-in eligible participant", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    store.addParticipant(optedInParticipant("p2", "+919811111111"));

    const res = await enqueueNewStudyAlerts(STUDY, store);
    expect(res.eligible).toBe(2);
    expect(res.enqueued).toBe(2);
    expect(store.rows).toHaveLength(2);
    expect(store.rows.every((r) => r.state === "pending")).toBe(true);
    expect(store.rows.every((r) => r.channel === ALERT_CHANNEL)).toBe(true);
    expect(
      store.rows.every((r) => r.template === NEW_STUDY_ALERT_TEMPLATE),
    ).toBe(true);
  });

  it("a re-trigger inserts NOTHING new (idempotent via the unique index)", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));

    const first = await enqueueNewStudyAlerts(STUDY, store);
    expect(first.enqueued).toBe(1);
    const second = await enqueueNewStudyAlerts(STUDY, store);
    expect(second.eligible).toBe(1);
    expect(second.enqueued).toBe(0);
    expect(store.rows).toHaveLength(1);
  });

  it("excludes participants without an encrypted phone / active consent / 18+", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("ok", "+919876543210"));
    // no encrypted phone
    store.addParticipant({
      id: "no_phone",
      alertPhoneE164Enc: null,
      acceptedAt: new Date(),
      withdrawnAt: null,
      eighteenPlus: true,
    });
    // withdrawn consent
    store.addParticipant({
      id: "withdrawn",
      alertPhoneE164Enc: encryptPii("+919800000000", KEY, alertPhoneAad("withdrawn")),
      acceptedAt: new Date(),
      withdrawnAt: new Date(),
      eighteenPlus: true,
    });
    // under 18
    store.addParticipant({
      id: "minor",
      alertPhoneE164Enc: encryptPii("+919700000000", KEY, alertPhoneAad("minor")),
      acceptedAt: new Date(),
      withdrawnAt: null,
      eighteenPlus: false,
    });

    const res = await enqueueNewStudyAlerts(STUDY, store);
    expect(res.eligible).toBe(1);
    expect(store.rows.map((r) => r.participantId)).toEqual(["ok"]);
  });
});

describe("drainNotifications — send + consent recheck (build #8)", () => {
  it("decrypts + sends each pending alert via the provider, marks sent", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    const provider = new DevNotificationProvider();
    const res = await drainNotifications(drainDeps(store, provider));

    expect(res.scanned).toBe(1);
    expect(res.sent).toBe(1);
    expect(store.rows[0]!.state).toBe("sent");
    // The provider received the DECRYPTED number + the study title.
    expect(provider.sent).toEqual([
      { toE164: "+919876543210", studyTitle: "Split the Loot" },
    ]);
  });

  it("CANCELS a pending alert when the participant opted out AFTER queueing (race)", async () => {
    const store = new FakeNotificationStore();
    const p = optedInParticipant("p1", "+919876543210");
    store.addParticipant(p);
    await enqueueNewStudyAlerts(STUDY, store);

    // Opt-out races the drain: NULL the encrypted phone + withdraw consent.
    p.alertPhoneE164Enc = null;
    p.acceptedAt = null;
    p.withdrawnAt = new Date();

    const provider = new DevNotificationProvider();
    const res = await drainNotifications(drainDeps(store, provider));

    expect(res.cancelled).toBe(1);
    expect(res.sent).toBe(0);
    expect(store.rows[0]!.state).toBe("cancelled");
    // NOTHING was sent to the provider for the opted-out participant.
    expect(provider.sent).toHaveLength(0);
  });

  it("CANCELS when consent was withdrawn but the phone column is briefly still set", async () => {
    const store = new FakeNotificationStore();
    const p = optedInParticipant("p1", "+919876543210");
    store.addParticipant(p);
    await enqueueNewStudyAlerts(STUDY, store);
    // Consent withdrawn (acceptedAt cleared) — recheck must cancel regardless.
    p.acceptedAt = null;
    p.withdrawnAt = new Date();

    const provider = new DevNotificationProvider();
    const res = await drainNotifications(drainDeps(store, provider));
    expect(res.cancelled).toBe(1);
    expect(provider.sent).toHaveLength(0);
  });

  it("marks a row FAILED (and bumps attempts) when the provider returns an error", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    const failing: NotificationProvider = {
      async sendNewStudyAlert() {
        return { ok: false, error: "provider 503" };
      },
    };
    const res = await drainNotifications(drainDeps(store, failing));
    expect(res.failed).toBe(1);
    expect(store.rows[0]!.state).toBe("failed");
    expect(store.rows[0]!.attempts).toBe(1);
    expect(store.rows[0]!.lastError).toBe("provider 503");
  });

  it("marks FAILED (never throws) when the envelope can't be decrypted", async () => {
    const store = new FakeNotificationStore();
    // Encrypt under a DIFFERENT participant's AAD so the drain's recheck AAD fails.
    const p: MemParticipant = {
      id: "p1",
      alertPhoneE164Enc: encryptPii("+919876543210", KEY, alertPhoneAad("other")),
      acceptedAt: new Date(),
      withdrawnAt: null,
      eighteenPlus: true,
    };
    store.addParticipant(p);
    await enqueueNewStudyAlerts(STUDY, store);

    const provider = new DevNotificationProvider();
    const res = await drainNotifications(drainDeps(store, provider));
    expect(res.failed).toBe(1);
    expect(store.rows[0]!.state).toBe("failed");
    expect(store.rows[0]!.lastError).toBe("alert phone decrypt failed");
    expect(provider.sent).toHaveLength(0);
  });

  // --- P0: atomic claim guarantees -------------------------------------------

  it("claim is atomic — two concurrent claims never return the same row (no double-send)", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    // Two drains race to claim the single pending row.
    const a = await store.claimNextPendingNotification(60_000);
    const b = await store.claimNextPendingNotification(60_000);

    expect(a).not.toBeNull();
    expect(b).toBeNull(); // the second drain gets nothing — no double-claim.
    expect(store.rows[0]!.state).toBe("sending");
  });

  it("a row CANCELLED after claim (withdrawal race) is NOT resurrected by markSent", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    // Drain claims the row; then a withdrawal force-cancels it before the terminal
    // mark lands. markSent must be a no-op (conditional on `sending`).
    const claimed = await store.claimNextPendingNotification(60_000);
    expect(claimed).not.toBeNull();
    store.forceCancel(claimed!.id);
    await store.markSent(claimed!.id, claimed!.claimToken);

    expect(store.rows[0]!.state).toBe("cancelled"); // stays cancelled, not "sent".
  });

  it("reclaims a STALE `sending` row (crashed drain) once its lease expires", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    // First claim leaves it `sending`; while fresh it is NOT reclaimable.
    const first = await store.claimNextPendingNotification(60_000);
    expect(first).not.toBeNull();
    expect(await store.claimNextPendingNotification(60_000)).toBeNull();

    // Simulate a crashed drain: backdate the claim 5 minutes. Now a 1-min lease
    // makes it stale and reclaimable (deterministic — no reliance on wall-clock).
    store.rows[0]!.claimedAt = new Date(Date.now() - 5 * 60_000);
    const reclaimed = await store.claimNextPendingNotification(60_000);
    expect(reclaimed?.id).toBe(first!.id);
    // The reclaim mints a DISTINCT token (so the old claimant can't clobber it).
    expect(reclaimed?.claimToken).not.toBe(first!.claimToken);
  });

  it("a STALE claimant's late markSent can NOT clobber the row a new drain reclaimed (P0 fix-2)", async () => {
    const store = new FakeNotificationStore();
    store.addParticipant(optedInParticipant("p1", "+919876543210"));
    await enqueueNewStudyAlerts(STUDY, store);

    // Drain A claims, then stalls past the lease (backdate its claim).
    const a = await store.claimNextPendingNotification(60_000);
    expect(a).not.toBeNull();
    store.rows[0]!.claimedAt = new Date(Date.now() - 5 * 60_000);

    // Drain B reclaims the stale row (fresh token) and sends successfully.
    const b = await store.claimNextPendingNotification(60_000);
    expect(b?.id).toBe(a!.id);
    await store.markSent(b!.id, b!.claimToken);
    expect(store.rows[0]!.state).toBe("sent");

    // Drain A finally returns and tries to mark its (now-stale) claim — must be a
    // no-op: the token no longer matches, so A can't overwrite B's terminal state.
    await store.markFailed(a!.id, a!.claimToken, "stale A timed out");
    expect(store.rows[0]!.state).toBe("sent"); // still B's outcome
    expect(store.rows[0]!.lastError).toBeNull();
  });
});
