import { describe, expect, it } from "vitest";
import {
  handleDeleteStudy,
  handleEditStudy,
  toUpdateStudyPatch,
} from "./editHandler.js";
import {
  createFakeOperatorRepo,
  emptyState,
  type FakeState,
} from "../../../../../test/fakeOperatorRepo.js";
import { toCreateStudyInput } from "../handler.js";

/**
 * Study EDIT / DELETE handlers (#68) over the in-memory OperatorRepo — the same
 * fake the create handler tests use, extended with `updateStudy` /
 * `deleteStudyIfEmpty`. Proves the rupee→paise coercion + the HTTP mapping of
 * the repo's typed integrity-gate refusals (no DB).
 */

async function seedStudy(state: FakeState) {
  const repo = createFakeOperatorRepo(state);
  const study = await repo.createStudy(
    toCreateStudyInput({
      name: "Split the Loot",
      title: "Split the Loot",
      mode: "experiment",
      taskUrl: "https://decisionlab.click/split-the-loot",
      priceRupees: 30,
      bonusRupees: 20,
      armField: "arm",
      armValues: ["A", "B"],
      minTimeS: 60,
      targetCompletions: 100,
      hmacSecretRef: "SPLIT_THE_LOOT_HMAC",
    }),
  );
  return { repo, study };
}

function addCompletion(state: FakeState, studyId: string) {
  state.completions.push({
    id: `c_${++state.seq}`,
    studyId,
    token: `tok_${state.seq}`,
    arm: "A",
    durationS: 90,
    attentionPass: true,
    verifiedAt: new Date(),
  });
}

describe("study-edit handler (#68)", () => {
  it("coerces rupees → integer paise the same way create does", () => {
    const patch = toUpdateStudyPatch({ priceRupees: 30, bonusRupees: 20 });
    expect(patch.pricePaise).toBe(3000n);
    expect(patch.bonusPaise).toBe(2000n);
  });

  it("422s an edit that narrows an experiment to an invalid arm contract", async () => {
    const state = emptyState();
    const { study } = await seedStudy(state); // experiment, arms ["A","B"]
    // 0 completions ⇒ arms are editable, but dropping to a single value would
    // make verifyCompletion reject every completion as arm_invalid → refuse.
    const res = await handleEditStudy(
      study.id,
      { armValues: ["only-one"] },
      createFakeOperatorRepo(state),
    );
    expect(res.status).toBe(422);
    expect(res.body).toEqual({ ok: false, reason: "invalid_arms" });
  });

  it("0 completions: a full edit (incl. frozen fields) succeeds", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    const res = await handleEditStudy(
      study.id,
      {
        name: "renamed",
        priceRupees: 50,
        taskUrl: "https://decisionlab.click/v2",
        minTimeS: 30,
        targetCompletions: 25,
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.study.name).toBe("renamed");
    expect(res.body.study.pricePaise).toBe(5000n);
    expect(res.body.study.taskUrl).toBe("https://decisionlab.click/v2");
    expect(res.body.study.minTimeS).toBe(30);
    expect(res.body.study.targetCompletions).toBe(25);
  });

  it("≥1 completion: a frozen-field edit is rejected (422 frozen_field)", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    addCompletion(state, study.id);
    const res = await handleEditStudy(study.id, { priceRupees: 99 }, repo);
    expect(res.status).toBe(422);
    if (res.status !== 422) throw new Error("unreachable");
    expect(res.body.reason).toBe("frozen_field");
  });

  it("≥1 completion: a name/title edit still succeeds", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    addCompletion(state, study.id);
    const res = await handleEditStudy(
      study.id,
      { name: "renamed live", title: "New Title" },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.study.name).toBe("renamed live");
    expect(res.body.study.title).toBe("New Title");
  });

  it("≥1 completion: raising the cap succeeds; lowering is rejected", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    addCompletion(state, study.id);
    const raise = await handleEditStudy(
      study.id,
      { targetCompletions: 500 },
      repo,
    );
    expect(raise.status).toBe(200);
    if (raise.status !== 200) throw new Error("unreachable");
    expect(raise.body.study.targetCompletions).toBe(500);

    const lower = await handleEditStudy(
      study.id,
      { targetCompletions: 10 },
      repo,
    );
    expect(lower.status).toBe(422);
    if (lower.status !== 422) throw new Error("unreachable");
    expect(lower.body.reason).toBe("cap_below_completed");
  });

  it("404s an edit on a missing study", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleEditStudy("nope", { name: "x" }, repo);
    expect(res.status).toBe(404);
  });

  it("rejects a malformed body (400)", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    const res = await handleEditStudy(study.id, { priceRupees: -5 }, repo);
    expect(res.status).toBe(400);
    if (res.status !== 400) throw new Error("unreachable");
    expect(res.body.reason).toBe("invalid");
  });
});

describe("study-delete handler (#68)", () => {
  it("deletes a study with 0 completions (200) and removes it", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    const res = await handleDeleteStudy(study.id, repo);
    expect(res.status).toBe(200);
    expect(state.studies).toHaveLength(0);
  });

  it("refuses to delete a study with ≥1 completion (409 has_completions)", async () => {
    const state = emptyState();
    const { repo, study } = await seedStudy(state);
    addCompletion(state, study.id);
    const res = await handleDeleteStudy(study.id, repo);
    expect(res.status).toBe(409);
    if (res.status !== 409) throw new Error("unreachable");
    expect(res.body.reason).toBe("has_completions");
    expect(state.studies).toHaveLength(1);
  });

  it("404s a delete on a missing study", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleDeleteStudy("nope", repo);
    expect(res.status).toBe(404);
  });
});
