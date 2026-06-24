import {
  submitGuessThePrice,
  validateGuessThePricePersona,
  isBatteryStudy,
  submitBattery,
  validateBatteryPersona,
  isBeatTheClockStudy,
  submitBeatTheClock,
  validateBeatTheClockPersona,
  type BatteryOutcomeInput,
} from "../../../../lib/stores";
import { getSession } from "../../../../lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /game/[studyId]/submit — the Study-Studio "Guess the Price" runtime's
 * SERVER edge (epic #87, build 3/5).
 *
 * The browser plays persona → (server-assigned) arm → comprehension → trial → buy
 * and POSTs the OUTCOME here. This route is the ONLY place the HMAC secret lives:
 * it (re)assigns the arm server-side (seeded by the attempt token — the client's
 * arm, if any, is ignored), builds the EXACT canonical completion body, signs it
 * with the study's resolved secret, and records it through the real
 * `verifyCompletion` → `applyCompletion` authority. The client never holds the
 * secret, the signature, or the authority to pay.
 *
 * Requires a `participant`-stage session and only ever completes THAT
 * participant's own live attempt. The buy/keep choice never changes the payout.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ studyId: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    return Response.json(
      { ok: false, reason: "no_participant_session" },
      { status: 401 },
    );
  }

  const { studyId } = await ctx.params;
  // The study is resolved + validated as a Guess-the-Price study inside
  // `submitGuessThePrice` (build 5/5: a `study_specs` lookup keyed by the UUID
  // study id, or the fixture slug no-DB). An unknown / non-GTP study → 404 there.

  let raw: Record<string, unknown>;
  try {
    raw = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, reason: "bad_request" }, { status: 400 });
  }

  const token = raw.token;
  if (typeof token !== "string" || !token) {
    return Response.json(
      { ok: false, reason: "missing_token" },
      { status: 400 },
    );
  }

  // BRANCH on the resolved template (epic #98): a Counter-Intuition Battery study
  // takes the multi-item submit; otherwise the single-outcome Guess-the-Price path
  // (byte-identical below). The battery client POSTs NO arms, no signature, no
  // secret — only persona + comprehensionChoice + per-item outcomes.
  if (await isBatteryStudy(studyId)) {
    const persona = validateBatteryPersona(raw.persona);
    if (!persona) {
      return Response.json(
        { ok: false, reason: "invalid_persona" },
        { status: 400 },
      );
    }
    if (!Array.isArray(raw.outcomes)) {
      return Response.json(
        { ok: false, reason: "missing_outcomes" },
        { status: 400 },
      );
    }
    // Keep only well-shaped {item_id, value} entries; the server validates each
    // against its server-assigned arm's allow-list inside `submitBattery`.
    const outcomes: BatteryOutcomeInput[] = raw.outcomes
      .filter(
        (o): o is { item_id: string; value: string } =>
          o !== null &&
          typeof o === "object" &&
          typeof (o as { item_id?: unknown }).item_id === "string" &&
          typeof (o as { value?: unknown }).value === "string",
      )
      .map((o) => ({ item_id: o.item_id, value: o.value }));
    const comprehensionChoice =
      typeof raw.comprehensionChoice === "string"
        ? raw.comprehensionChoice
        : null;

    // NOTE: a client `arm` (top-level or per-item) is DELIBERATELY ignored — each
    // item's arm is (re)assigned server-side from the token in `submitBattery`.
    const batteryResult = await submitBattery(
      { token, persona, comprehensionChoice, outcomes },
      session.participantId,
      studyId,
    );
    return Response.json(batteryResult.body, { status: batteryResult.status });
  }

  // BRANCH on a Beat the Clock study (epic #112): the single-session timed-deal
  // submit. The client POSTs NO arm, no signature, no secret — only persona +
  // comprehensionChoice + the binary `converted` outcome + the deal ids it CLAIMED.
  // CHOICE-LINKED PAYOUT (#113): the server RE-DERIVES ₹ from `claimedDealIds`
  // against the spec (never a client amount), with an ARM-INVARIANT computation. The
  // arm is (re)assigned server-side from the token.
  if (await isBeatTheClockStudy(studyId)) {
    const persona = validateBeatTheClockPersona(raw.persona);
    if (!persona) {
      return Response.json(
        { ok: false, reason: "invalid_persona" },
        { status: 400 },
      );
    }
    if (typeof raw.converted !== "boolean") {
      return Response.json(
        { ok: false, reason: "missing_converted" },
        { status: 400 },
      );
    }
    // The claimed deal ids are UNTRUSTED client input: keep only the string entries
    // and let the server-side recompute (`submitBeatTheClock` → computeBeatThe
    // ClockPayout) drop any unknown / decoy / duplicate id and derive the ₹. A
    // missing/wrong-typed field ⇒ no claims ⇒ the guaranteed floor (cold-start trust).
    const claimedDealIds = Array.isArray(raw.claimedDealIds)
      ? raw.claimedDealIds.filter((d): d is string => typeof d === "string")
      : [];
    const comprehensionChoice =
      typeof raw.comprehensionChoice === "string"
        ? raw.comprehensionChoice
        : null;
    // NOTE: a client `arm` is DELIBERATELY ignored — re-assigned server-side. A
    // client-sent AMOUNT (if any) is also ignored — the server re-derives it.
    const btcResult = await submitBeatTheClock(
      { token, persona, converted: raw.converted, comprehensionChoice, claimedDealIds },
      session.participantId,
      studyId,
    );
    return Response.json(btcResult.body, { status: btcResult.status });
  }

  // Validate the persona against the template's allow-lists (an off-list value
  // would be dropped at export, so it's rejected here rather than silently lost).
  const persona = validateGuessThePricePersona(raw.persona);
  if (!persona) {
    return Response.json(
      { ok: false, reason: "invalid_persona" },
      { status: 400 },
    );
  }

  if (typeof raw.bought !== "boolean") {
    return Response.json(
      { ok: false, reason: "missing_bought" },
      { status: 400 },
    );
  }
  // The RAW comprehension choice — graded SERVER-SIDE (the client cannot assert
  // its own pass). Duration is also SERVER-measured (from the recorded play-start),
  // so neither the attention nor the anti-fast-play gate trusts client JSON.
  const comprehensionChoice =
    typeof raw.comprehensionChoice === "string" ? raw.comprehensionChoice : null;

  // NOTE: the client may send an `arm` field; it is DELIBERATELY ignored. The arm
  // is (re)assigned server-side inside `submitGuessThePrice` from the token.
  const result = await submitGuessThePrice(
    { token, persona, bought: raw.bought, comprehensionChoice },
    session.participantId,
    studyId,
  );
  return Response.json(result.body, { status: result.status });
}
