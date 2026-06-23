import { z } from "zod";
import { getBehaviorSchema, rupeesToPaise } from "@senu/core";
import type { CreateStudyInput, OperatorRepo, StudyListRow } from "@senu/db";

/**
 * Study-create handler (build #5, DESIGN §7.1 lean study-creation, operator
 * side). The operator's "New study" form posts the fields; we validate, convert
 * rupees → integer paise (A3, never a float on the wire), normalize the Mode-A
 * arm contract, and insert. The ledger accounts are seeded idempotently
 * out-of-band (`seedDemo`) so a fresh study reuses the shared Phase-1 accounts.
 *
 * Pure w.r.t. IO: takes the parsed body + the repo, so it is unit-testable
 * against an in-memory OperatorRepo with no DB.
 */

export const createStudySchema = z
  .object({
    name: z.string().trim().min(1, "name is required"),
    title: z.string().trim().min(1).optional(),
    mode: z.enum(["data_collection", "experiment"]),
    taskUrl: z.string().trim().url("taskUrl must be a URL"),
    // Rupees on the wire (the form shows ₹); converted to paise below.
    priceRupees: z.number().positive("price must be positive"),
    // The discretionary effort-bonus in rupees (build #7). Optional — omitted/0
    // ⇒ base-only study. Auto-released on a clean completion; withheld for review
    // on a flagged one.
    bonusRupees: z
      .number()
      .nonnegative("bonus must be zero or positive")
      .optional(),
    // The behavior export schema id (codebook) for this study's task type. Must
    // be a registered schema; omitted ⇒ no envelope export for the study. Bound
    // server-side so the export never takes a caller-supplied schema (which would
    // silently mislabel the payload).
    behaviorSchemaId: z.string().trim().min(1).optional(),
    armField: z.string().trim().min(1).optional(),
    armValues: z.array(z.string().trim().min(1)).optional(),
    minTimeS: z.number().int().nonnegative().default(0),
    // Budget cap (build: study budget cap). Optional — omitted/null = uncapped.
    // A positive integer caps verified completions at the target audience size.
    targetCompletions: z
      .number()
      .int()
      .positive("target completions must be a positive whole number")
      .optional(),
    hmacSecretRef: z.string().trim().min(1, "hmacSecretRef is required"),
  })
  .superRefine((v, ctx) => {
    if (v.behaviorSchemaId && !getBehaviorSchema(v.behaviorSchemaId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["behaviorSchemaId"],
        message: `unknown behavior schema '${v.behaviorSchemaId}'`,
      });
    }
    if (v.mode === "experiment") {
      if (!v.armField) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["armField"],
          message: "experiments must declare an arm field (DESIGN §7.3)",
        });
      }
      if (!v.armValues || v.armValues.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["armValues"],
          message: "experiments must declare ≥2 allowed arm values",
        });
      }
    }
  });

export type CreateStudyBody = z.infer<typeof createStudySchema>;

export function toCreateStudyInput(body: CreateStudyBody): CreateStudyInput {
  const isExperiment = body.mode === "experiment";
  return {
    name: body.name,
    title: body.title?.length ? body.title : body.name,
    mode: body.mode,
    taskUrl: body.taskUrl,
    // rupeesToPaise validates + rounds to a safe integer Paise; the study row
    // stores paise as bigint (A3), so widen the validated number.
    pricePaise: BigInt(rupeesToPaise(body.priceRupees)),
    // Build #7: effort-bonus in paise (0 ⇒ base-only). Same paise discipline (A3).
    bonusPaise: BigInt(rupeesToPaise(body.bonusRupees ?? 0)),
    behaviorSchemaId: body.behaviorSchemaId ?? null,
    armField: isExperiment ? (body.armField ?? null) : null,
    armValues: isExperiment ? (body.armValues ?? null) : null,
    minTimeS: body.minTimeS,
    // null = uncapped (the budget cap is optional, build: study budget cap).
    targetCompletions: body.targetCompletions ?? null,
    hmacSecretRef: body.hmacSecretRef,
  };
}

export async function handleCreateStudy(
  raw: unknown,
  repo: OperatorRepo,
): Promise<
  | { status: 200; body: { ok: true; study: StudyListRow } }
  | { status: 400; body: { ok: false; reason: "invalid"; errors: string[] } }
> {
  const parsed = createStudySchema.safeParse(raw);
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
  const study = await repo.createStudy(toCreateStudyInput(parsed.data));
  return { status: 200, body: { ok: true, study } };
}

/**
 * JSON-serialize a study-create response body that may carry `bigint` fields.
 * The study row stores `pricePaise`/`bonusPaise` as bigint (A3), and both
 * `Response.json` and `JSON.stringify` THROW on a BigInt ("Do not know how to
 * serialize a BigInt"). Because the insert runs BEFORE the response is built,
 * that throw 500s the create AFTER the row already landed — so the operator
 * sees a failure and retries into silent duplicates. We serialize bigints as
 * exact decimal STRINGS (never a lossy float — A3); the only consumer (the New
 * Study form) reads `study.id`, so the string paise are inert on the wire.
 */
export function bigintSafeStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
}
