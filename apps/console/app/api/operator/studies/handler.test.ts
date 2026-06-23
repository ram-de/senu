import { describe, expect, it } from "vitest";
import {
  bigintSafeStringify,
  handleCreateStudy,
  toCreateStudyInput,
} from "./handler.js";
import {
  createFakeOperatorRepo,
  emptyState,
} from "../../../../test/fakeOperatorRepo.js";

describe("study-create handler (build #5)", () => {
  it("creates a data-collection study and converts ₹ → integer paise", async () => {
    const state = emptyState();
    const repo = createFakeOperatorRepo(state);
    const res = await handleCreateStudy(
      {
        name: "Reaction Baseline",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/reaction",
        priceRupees: 30,
        minTimeS: 45,
        hmacSecretRef: "REACTION_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.ok).toBe(true);
    expect(res.body.study.pricePaise).toBe(3000n); // ₹30 → 3000 paise
    expect(res.body.study.title).toBe("Reaction Baseline"); // defaults to name
    expect(res.body.study.armField).toBeNull();
    expect(res.body.study.behaviorSchemaId).toBeNull(); // none bound by default
    expect(state.studies).toHaveLength(1);
  });

  it("binds a registered behavior schema and rejects an unknown one", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const ok = await handleCreateStudy(
      {
        name: "Split the Loot",
        mode: "experiment",
        taskUrl: "https://decisionlab.click/split-the-loot",
        priceRupees: 30,
        minTimeS: 60,
        hmacSecretRef: "SPLIT_THE_LOOT_HMAC",
        armField: "arm",
        armValues: ["A", "B"],
        behaviorSchemaId: "split_the_loot.v1",
      },
      repo,
    );
    expect(ok.status).toBe(200);
    if (ok.status === 200) {
      expect(ok.body.study.behaviorSchemaId).toBe("split_the_loot.v1");
    }

    const bad = await handleCreateStudy(
      {
        name: "Ghost",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/ghost",
        priceRupees: 30,
        minTimeS: 10,
        hmacSecretRef: "GHOST_HMAC",
        behaviorSchemaId: "ghost_task.v1",
      },
      repo,
    );
    expect(bad.status).toBe(400);
  });

  it("maps the effort-bonus ₹ → bonusPaise, defaulting to 0 when omitted (build #7)", () => {
    // With a bonus: ₹20 → 2000 paise on the study input.
    expect(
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
        hmacSecretRef: "SPLIT_THE_LOOT_HMAC",
      }).bonusPaise,
    ).toBe(2000n);
    // Omitted ⇒ base-only study (bonusPaise 0).
    expect(
      toCreateStudyInput({
        name: "Reaction Baseline",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/reaction",
        priceRupees: 30,
        minTimeS: 45,
        hmacSecretRef: "REACTION_HMAC",
      }).bonusPaise,
    ).toBe(0n);
  });

  it("serializes the created study's bigint paise without a 500 (BigInt regression)", async () => {
    // Regression: the route used `Response.json(body)`, which (like
    // JSON.stringify) THROWS on a BigInt. Because the insert runs before the
    // response is built, that 500'd the create AFTER the row landed — the
    // operator saw a failure and retried into silent duplicates. The route now
    // serializes via `bigintSafeStringify`.
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleCreateStudy(
      {
        name: "Bonus Study",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/bonus",
        priceRupees: 30,
        bonusRupees: 20,
        hmacSecretRef: "BONUS_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    // The raw body still throws — this is exactly what broke the route…
    expect(() => JSON.stringify(res.body)).toThrow(/BigInt/);
    // …and the bigint-safe path serializes the bigint `pricePaise` as an exact
    // decimal string (A3 — never a lossy float) without throwing.
    const parsed = JSON.parse(bigintSafeStringify(res.body));
    expect(parsed.ok).toBe(true);
    expect(parsed.study.pricePaise).toBe("3000");
  });

  it("creates an experiment with the Mode-A arm contract", async () => {
    const state = emptyState();
    const repo = createFakeOperatorRepo(state);
    const res = await handleCreateStudy(
      {
        name: "Split the Loot",
        title: "Split the Loot",
        mode: "experiment",
        taskUrl: "https://decisionlab.click/split-the-loot",
        priceRupees: 50,
        armField: "arm",
        armValues: ["A", "B"],
        minTimeS: 60,
        hmacSecretRef: "SPLIT_THE_LOOT_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.study.pricePaise).toBe(5000n);
    expect(res.body.study.armField).toBe("arm");
    expect(res.body.study.armValues).toEqual(["A", "B"]);
  });

  it("accepts an optional target_completions and stores it as the cap", async () => {
    const state = emptyState();
    const repo = createFakeOperatorRepo(state);
    const res = await handleCreateStudy(
      {
        name: "Capped Study",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/capped",
        priceRupees: 50,
        targetCompletions: 200,
        hmacSecretRef: "CAPPED_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.study.targetCompletions).toBe(200);
  });

  it("defaults target_completions to null (uncapped) when omitted", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleCreateStudy(
      {
        name: "Uncapped",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/uncapped",
        priceRupees: 50,
        hmacSecretRef: "UNCAPPED_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(200);
    if (res.status !== 200) throw new Error("unreachable");
    expect(res.body.study.targetCompletions).toBeNull();
  });

  it("rejects a non-positive / non-integer target_completions (400)", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleCreateStudy(
      {
        name: "Bad cap",
        mode: "data_collection",
        taskUrl: "https://decisionlab.click/x",
        priceRupees: 50,
        targetCompletions: 0,
        hmacSecretRef: "X",
      },
      repo,
    );
    expect(res.status).toBe(400);
  });

  it("rejects an experiment with no declared arm contract (400)", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleCreateStudy(
      {
        name: "Bad experiment",
        mode: "experiment",
        taskUrl: "https://decisionlab.click/x",
        priceRupees: 50,
        hmacSecretRef: "X_HMAC",
      },
      repo,
    );
    expect(res.status).toBe(400);
    if (res.status !== 400) throw new Error("unreachable");
    expect(res.body.reason).toBe("invalid");
    expect(res.body.errors.join(" ")).toMatch(/arm/i);
  });

  it("rejects a non-URL task and a non-positive price (400)", async () => {
    const repo = createFakeOperatorRepo(emptyState());
    const res = await handleCreateStudy(
      {
        name: "Bad",
        mode: "data_collection",
        taskUrl: "not-a-url",
        priceRupees: 0,
        hmacSecretRef: "X",
      },
      repo,
    );
    expect(res.status).toBe(400);
  });

  it("list reflects created studies (newest first)", async () => {
    const state = emptyState();
    const repo = createFakeOperatorRepo(state);
    await repo.createStudy(
      toCreateStudyInput({
        name: "A",
        mode: "data_collection",
        taskUrl: "https://x.test/a",
        priceRupees: 10,
        minTimeS: 0,
        hmacSecretRef: "A",
      }),
    );
    await repo.createStudy(
      toCreateStudyInput({
        name: "B",
        mode: "data_collection",
        taskUrl: "https://x.test/b",
        priceRupees: 10,
        minTimeS: 0,
        hmacSecretRef: "B",
      }),
    );
    const list = await repo.listStudies();
    expect(list.map((s) => s.name)).toEqual(["B", "A"]);
  });
});
