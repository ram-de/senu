import { redirect } from "next/navigation";
import {
  GUESS_THE_PRICE_PERSONA_ITEMS,
  GUESS_THE_PRICE_COMPREHENSION,
  DEFAULT_GUESS_THE_PRICE_PRODUCT,
  COUNTER_INTUITION_BATTERY_PERSONA_ITEMS,
  COUNTER_INTUITION_BATTERY_COMPREHENSION,
  BEAT_THE_CLOCK_PERSONA_ITEMS,
  BEAT_THE_CLOCK_COMPREHENSION,
} from "@senu/core";
import {
  guessThePriceView,
  isLiveGuessThePriceAttempt,
  recordGuessThePriceStart,
  resolveGuessThePriceSpec,
  resolveBatterySpec,
  batteryViews,
  resolveBeatTheClockSpec,
  beatTheClockView,
  resolveArmSeed,
} from "../../../lib/stores";
import { getSession } from "../../../lib/session";
import { GuessThePriceGame } from "../../../components/GuessThePriceGame";
import { CounterIntuitionBatteryGame } from "../../../components/CounterIntuitionBatteryGame";
import { BeatTheClockGame } from "../../../components/BeatTheClockGame";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * /game/[studyId] — the Study-Studio "Guess the Price" native runtime (epic #87,
 * build 3/5). A SERVER component: it gates on the participant session, resolves
 * the SERVER-ASSIGNED arm's trial view-model (anchor or not — never the arm name),
 * and hands the client only the data it needs to render. The arm name itself never
 * reaches the client; it only appears in the signed completion the submit route
 * builds. The token enters via the launch URL (`?participant_id=TOKEN`), the same
 * entry the existing task flow uses.
 */
export default async function GamePage({
  params,
  searchParams,
}: {
  params: Promise<{ studyId: string }>;
  searchParams: Promise<{ participant_id?: string }>;
}) {
  const session = await getSession();
  if (!session || session.stage !== "participant" || !session.participantId) {
    redirect("/");
  }

  const { studyId } = await params;
  const { participant_id: token } = await searchParams;

  if (!token) {
    redirect("/");
  }

  // BRANCH on the resolved template (epic #98): a Counter-Intuition Battery spec →
  // the multi-item battery runtime; otherwise fall through to the byte-identical
  // Guess-the-Price runtime. The battery resolver returns null for any non-battery
  // study, so this never affects the single-outcome path.
  const batterySpec = await resolveBatterySpec(studyId);
  if (batterySpec) {
    // Same LIVE-attempt gate (study-agnostic — token + participant + study scope)
    // and the same SERVER-SIDE play-start clock the GTP runtime uses.
    if (
      !(await isLiveGuessThePriceAttempt(token, session.participantId, studyId))
    ) {
      redirect("/");
    }
    await recordGuessThePriceStart(token);

    // SERVER-SIDE per-item arm resolution + per-participant shuffle: each item's
    // resolved arm copy + choices cross to the client — never the arm name. The
    // submit route re-derives each arm from the same SEED (+ item id) to sign.
    // The arm SEED is sticky per participant on a repeat study (#121) and the token
    // otherwise, computed identically here and at submit so render and signature
    // agree. Copy renders in `en` (the authoritative locale); `batteryViews` is
    // locale-parameterized for a future per-participant locale source.
    const seed = await resolveArmSeed(token, session.participantId, studyId);
    const items = batteryViews(batterySpec, seed);
    return (
      <CounterIntuitionBatteryGame
        studyId={studyId}
        token={token}
        items={items}
        personaItems={[...COUNTER_INTUITION_BATTERY_PERSONA_ITEMS]}
        comprehension={COUNTER_INTUITION_BATTERY_COMPREHENSION}
      />
    );
  }

  // BRANCH on a Beat the Clock spec (epic #112): a `beat_the_clock.v1` study → the
  // single-session timed-deal runtime. The resolver returns null for any non-BTC
  // study, so this never affects the GTP / battery paths. Same LIVE-attempt gate +
  // SERVER-SIDE play-start clock; only the arm's PRESENTATION (the resolved feed +
  // timer style) crosses to the client — never the arm name (blinding intact).
  const beatTheClockSpec = await resolveBeatTheClockSpec(studyId);
  if (beatTheClockSpec) {
    if (
      !(await isLiveGuessThePriceAttempt(token, session.participantId, studyId))
    ) {
      redirect("/");
    }
    await recordGuessThePriceStart(token);

    // STICKY arm seed (#121): per-participant on a repeat study, the token otherwise.
    const seed = await resolveArmSeed(token, session.participantId, studyId);
    const view = beatTheClockView(beatTheClockSpec, seed);
    return (
      <BeatTheClockGame
        studyId={studyId}
        token={token}
        view={view}
        personaItems={[...BEAT_THE_CLOCK_PERSONA_ITEMS]}
        comprehension={BEAT_THE_CLOCK_COMPREHENSION}
      />
    );
  }

  // Resolve the study's spec (build 5/5): the persisted `study_specs` spec keyed by
  // the UUID study id (DB) or the fixture spec for the fixture slug (no-DB). Null =
  // unknown study, no bound spec, or not a Guess-the-Price template — redirect.
  const spec = await resolveGuessThePriceSpec(studyId);
  if (!spec) {
    redirect("/");
  }

  // Gate on a LIVE attempt owned by this participant for this study BEFORE
  // rendering (codex P2): a stale / used / cross-study launch link must never let
  // the participant do unrewarded work — the submit route would reject it anyway.
  if (!(await isLiveGuessThePriceAttempt(token, session.participantId, studyId))) {
    redirect("/");
  }

  // Record the SERVER-SIDE play-start (idempotent — a reload can't reset it). The
  // submit derives the anti-fast-play duration from this server clock, not from a
  // client-supplied value (codex P1). DB-backed studies persist it to the durable
  // `attempts.play_started_at` column (multi-instance safe).
  await recordGuessThePriceStart(token);

  // SERVER-SIDE arm resolution from the study's spec: only the trial view (anchor
  // shown or not) crosses to the client — never the arm's role/name (the participant
  // can't infer the manipulation). The submit route re-derives the arm to sign from
  // the SAME seed. The seed is sticky per participant on a repeat study (#121), the
  // token otherwise — so a returning participant always lands in the SAME arm.
  const seed = await resolveArmSeed(token, session.participantId, studyId);
  const view = guessThePriceView(spec, seed);

  return (
    <GuessThePriceGame
      studyId={studyId}
      token={token}
      anchorShown={view.anchorShown}
      anchorLabel={view.anchorLabel}
      product={DEFAULT_GUESS_THE_PRICE_PRODUCT}
      personaItems={[...GUESS_THE_PRICE_PERSONA_ITEMS]}
      comprehension={GUESS_THE_PRICE_COMPREHENSION}
    />
  );
}
