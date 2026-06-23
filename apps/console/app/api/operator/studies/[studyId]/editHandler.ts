import { z } from "zod";
import { rupeesToPaise } from "@senu/core";
import type {
  OperatorRepo,
  StudyListRow,
  UpdateStudyPatch,
} from "@senu/db";

/**
 * Study EDIT / DELETE handlers (#68) — the lifecycle's edit + delete-if-empty
 * legs, pure w.r.t. IO (take the parsed body + the repo) so they unit-test
 * against the in-memory OperatorRepo with no DB.
 *
 * The integrity gate is enforced SERVER-SIDE in `OperatorRepo.updateStudy`'s one
 * transaction (keyed on the live completion count) — this handler only parses +
 * coerces rupees → integer paise the SAME way the create handler does (A3, never
 * a float on the wire) and maps the repo's typed refusals to HTTP.
 */

export const editStudySchema = z
  .object({
    // Cosmetic — always editable.
    name: z.string().trim().min(1).optional(),
    title: z.string().trim().min(1).optional(),
    mode: z.enum(["data_collection", "experiment"]).optional(),
    taskUrl: z.string().trim().url("taskUrl must be a URL").optional(),
    // Rupees on the wire (the form shows ₹); converted to paise below — exactly
    // as the create flow does (rupeesToPaise → bigint).
    priceRupees: z.number().positive("price must be positive").optional(),
    bonusRupees: z
      .number()
      .nonnegative("bonus must be zero or positive")
      .optional(),
    armField: z.string().trim().min(1).optional(),
    armValues: z.array(z.string().trim().min(1)).optional(),
    minTimeS: z.number().int().nonnegative().optional(),
    // Budget cap. `null` clears it (only allowed at 0 completions — the repo's
    // raise-only gate refuses a clear once data exists). A positive integer caps.
    targetCompletions: z
      .number()
      .int()
      .positive("target completions must be a positive whole number")
      .nullable()
      .optional(),
  })
  .strict();

export type EditStudyBody = z.infer<typeof editStudySchema>;

/** Build the repo patch from the parsed body (rupees → paise, A3). */
export function toUpdateStudyPatch(body: EditStudyBody): UpdateStudyPatch {
  const patch: UpdateStudyPatch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.title !== undefined) patch.title = body.title;
  if (body.mode !== undefined) patch.mode = body.mode;
  if (body.taskUrl !== undefined) patch.taskUrl = body.taskUrl;
  // Same rupee→paise coercion as the create handler (BigInt(rupeesToPaise(…))).
  if (body.priceRupees !== undefined)
    patch.pricePaise = BigInt(rupeesToPaise(body.priceRupees));
  if (body.bonusRupees !== undefined)
    patch.bonusPaise = BigInt(rupeesToPaise(body.bonusRupees));
  if (body.armField !== undefined) patch.armField = body.armField;
  if (body.armValues !== undefined) patch.armValues = body.armValues;
  if (body.minTimeS !== undefined) patch.minTimeS = body.minTimeS;
  if (body.targetCompletions !== undefined)
    patch.targetCompletions = body.targetCompletions;
  return patch;
}

export type EditStudyResult =
  | { status: 200; body: { ok: true; study: StudyListRow } }
  | { status: 400; body: { ok: false; reason: "invalid"; errors: string[] } }
  | { status: 404; body: { ok: false; reason: "not_found" } }
  // A frozen-field change / a cap lowered below the completed count after ≥1
  // completion, or an experiment edited to an invalid arm contract: a CONFLICT
  // with the collected data / study validity (422 Unprocessable Entity).
  | {
      status: 422;
      body: {
        ok: false;
        reason: "frozen_field" | "cap_below_completed" | "invalid_arms";
      };
    };

export async function handleEditStudy(
  studyId: string,
  raw: unknown,
  repo: OperatorRepo,
): Promise<EditStudyResult> {
  const parsed = editStudySchema.safeParse(raw);
  if (!parsed.success) {
    return {
      status: 400,
      body: {
        ok: false,
        reason: "invalid",
        errors: parsed.error.issues.map(
          (i) => `${i.path.join(".") || "(root)"}: ${i.message}`,
        ),
      },
    };
  }

  const result = await repo.updateStudy(studyId, toUpdateStudyPatch(parsed.data));
  if (result === null) {
    return { status: 404, body: { ok: false, reason: "not_found" } };
  }
  if (!result.ok) {
    return { status: 422, body: { ok: false, reason: result.reason } };
  }
  return { status: 200, body: { ok: true, study: result.study } };
}

export type DeleteStudyResponse =
  | { status: 200; body: { ok: true } }
  | { status: 404; body: { ok: false; reason: "not_found" } }
  // Real data + payout liabilities exist (≥1 completion): a CONFLICT (409).
  | { status: 409; body: { ok: false; reason: "has_completions" } };

export async function handleDeleteStudy(
  studyId: string,
  repo: OperatorRepo,
): Promise<DeleteStudyResponse> {
  const result = await repo.deleteStudyIfEmpty(studyId);
  if (result === null) {
    return { status: 404, body: { ok: false, reason: "not_found" } };
  }
  if (!result.ok) {
    return { status: 409, body: { ok: false, reason: result.reason } };
  }
  return { status: 200, body: { ok: true } };
}
