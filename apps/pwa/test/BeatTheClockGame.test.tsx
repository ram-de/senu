import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beatTheClockSessionView,
  buildDefaultBeatTheClockSpec,
  resolveBeatTheClockDeals,
  BEAT_THE_CLOCK_COMPREHENSION,
  BEAT_THE_CLOCK_PERSONA_ITEMS,
  BEAT_THE_CLOCK_DEALS_V1,
  type BeatTheClockSessionView,
  type BtcLever,
} from "@senu/core";
import { BeatTheClockGame } from "../components/BeatTheClockGame";

/**
 * Component test for the Beat the Clock runtime UI. The contract this guards:
 *   • the PERSONA phase precedes the SESSION (the contamination firewall) — the
 *     deal feed is unreachable until persona + comprehension are answered;
 *   • the client renders ONLY the server-resolved presentation (feed + timer style)
 *     and never an arm name;
 *   • the claim-with-countdown logic against the shared session clock banks a
 *     completed deal's value (and an arm changes presentation, never the values);
 *   • the finish POSTs to the submit route WITHOUT an arm and with only the flat
 *     `converted` outcome (no per-deal behavior in the payload — that's #113/#114).
 */

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const items = [...BEAT_THE_CLOCK_PERSONA_ITEMS];
const POOL = BEAT_THE_CLOCK_DEALS_V1;

/** A small, controllable session view (a short clock + a couple of cheap deals so
 * the claim countdown completes within a few fake-timer ticks). */
function makeView(overrides?: Partial<BeatTheClockSessionView>): BeatTheClockSessionView {
  const deals = resolveBeatTheClockDeals(
    [
      { id: "cheap", name: { en: "Cheap" }, emoji: "⚡", valuePaise: 400, timeCostS: 2 },
      { id: "mid", name: { en: "Mid" }, emoji: "✨", valuePaise: 600, timeCostS: 3 },
    ],
    { sortMode: "value", timerStyle: "calm" },
  );
  return {
    deals,
    timerStyle: "calm",
    sessionDurationS: 20,
    payoutFloorPaise: 2000,
    payoutCapPaise: 6000,
    ...overrides,
  };
}

function renderGame(view = makeView()) {
  return render(
    <BeatTheClockGame
      studyId="study_beat_the_clock"
      token="tok_test"
      view={view}
      personaItems={items}
      comprehension={BEAT_THE_CLOCK_COMPREHENSION}
    />,
  );
}

function advanceToSession() {
  fireEvent.click(screen.getByTestId("btc-start"));
  expect(screen.getByTestId("btc-persona")).toBeTruthy();
  // The feed is NOT present yet (firewall).
  expect(screen.queryByTestId("btc-feed")).toBeNull();
  for (const item of items) {
    fireEvent.click(screen.getByTestId(`persona-${item.id}-${item.options[0]!.value}`));
  }
  fireEvent.click(screen.getByTestId("btc-persona-next"));
  expect(screen.getByTestId("btc-comprehension")).toBeTruthy();
  expect(screen.queryByTestId("btc-feed")).toBeNull();
  fireEvent.click(
    screen.getByTestId(`comprehension-${BEAT_THE_CLOCK_COMPREHENSION.correctValue}`),
  );
  fireEvent.click(screen.getByTestId("btc-comprehension-next"));
  expect(screen.getByTestId("btc-feed")).toBeTruthy();
}

describe("BeatTheClockGame — persona-before-session firewall", () => {
  it("does not reach the deal feed until persona + comprehension are done", () => {
    renderGame();
    advanceToSession();
    expect(screen.getByTestId("btc-feed")).toBeTruthy();
  });
});

describe("BeatTheClockGame — blinding (no arm leaks to the client)", () => {
  it("renders the spec's session view without any arm identity in the DOM", () => {
    const spec = buildDefaultBeatTheClockSpec();
    const view = beatTheClockSessionView(spec, POOL, "tok_view");
    const { container } = renderGame(view);
    advanceToSession();
    const html = container.innerHTML;
    expect(html).not.toContain("control");
    expect(html).not.toContain("treatment");
    expect(html).not.toContain("baseline");
    expect(html).not.toContain("manipulation");
  });
});

describe("BeatTheClockGame — claim/countdown against the shared session clock", () => {
  it("marks a deal claimed when its countdown completes (non-monetary progress)", () => {
    vi.useFakeTimers();
    renderGame();
    advanceToSession();
    // The progress indicator is the NON-monetary deals-grabbed count (no ₹ wallet).
    expect(screen.getByTestId("btc-grabbed").textContent).toContain("0");
    // There is deliberately NO running ₹ wallet (the payout is flat — #113).
    expect(screen.queryByTestId("btc-wallet")).toBeNull();

    fireEvent.click(screen.getByTestId("btc-claim-cheap"));
    // The active claim shows a progress bar + a "…" claim label.
    expect(screen.getByTestId("btc-progress-cheap")).toBeTruthy();

    // Drive the shared clock past the 2s cheap-deal countdown (+ slack).
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    // The deal is banked → grabbed count is 1; the deal is marked done (✓).
    expect(screen.getByTestId("btc-grabbed").textContent).toContain("1");
    expect(screen.getByTestId("btc-claim-cheap").textContent).toBe("✓");
  });

  it("only one claim runs at a time (a second deal is disabled while one is active)", () => {
    vi.useFakeTimers();
    renderGame();
    advanceToSession();
    fireEvent.click(screen.getByTestId("btc-claim-cheap"));
    // The other deal's claim is disabled while a claim is active.
    expect(
      (screen.getByTestId("btc-claim-mid") as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("ends the session when the shared clock runs out", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ ok: true, arm: "control", converted: false })),
    );
    renderGame(makeView({ sessionDurationS: 3 }));
    advanceToSession();
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    // The clock hit 0 → the session auto-finishes → submit fires → done screen.
    await vi.waitFor(() => expect(screen.getByTestId("btc-done")).toBeTruthy());
  });
});

describe("BeatTheClockGame — lever presentation (server-resolved)", () => {
  it("renders the LOUD timer treatment when the arm's timer style is loud", () => {
    renderGame(makeView({ timerStyle: "loud" }));
    advanceToSession();
    expect(screen.getByTestId("btc-clock").getAttribute("data-loud")).toBe("true");
  });

  it("renders an urgency badge + savings pill + decoy when the lever sets them", () => {
    const lever: BtcLever = {
      sortMode: "value",
      timerStyle: "calm",
      savingsFraming: true,
      urgencyBadge: { dealId: "mid", label: { en: "Almost gone" } },
      decoy: { enabled: true, targetDealId: "mid" },
    };
    const deals = resolveBeatTheClockDeals(
      [
        { id: "cheap", name: { en: "Cheap" }, emoji: "⚡", valuePaise: 400, timeCostS: 2 },
        { id: "mid", name: { en: "Mid" }, emoji: "✨", valuePaise: 600, timeCostS: 3 },
      ],
      lever,
    );
    renderGame(makeView({ deals }));
    advanceToSession();
    expect(screen.getByTestId("btc-badge-mid").textContent).toBe("Almost gone");
    expect(screen.getByTestId("btc-save-mid")).toBeTruthy();
    // The injected decoy renders as its own card — but is NOT claimable (the
    // actionable deal set stays arm-invariant; the decoy only exerts the attraction
    // effect on the target's appeal, it can never be claimed/banked).
    expect(screen.getByTestId("btc-deal-decoy:mid")).toBeTruthy();
    const decoyBtn = screen.getByTestId("btc-claim-decoy:mid") as HTMLButtonElement;
    expect(decoyBtn.disabled).toBe(true);
    // The real target IS claimable.
    expect((screen.getByTestId("btc-claim-mid") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("BeatTheClockGame — no monetary UX (flat payout, #112)", () => {
  it("shows no running ₹ wallet, no floor/cap, and a generic done screen", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, converted: false }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { container } = renderGame();
    // Intro: no guaranteed/cap rupee copy.
    expect(container.textContent ?? "").not.toMatch(/guaranteed/i);
    advanceToSession();
    expect(screen.queryByTestId("btc-wallet")).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByTestId("btc-finish"));
    });
    await waitFor(() => expect(screen.getByTestId("btc-done")).toBeTruthy());
    // The done screen does not claim a variable "you earned ₹X".
    expect(screen.getByTestId("btc-done").textContent ?? "").not.toMatch(/you earned/i);
  });
});

describe("BeatTheClockGame — finish posts the flat, arm-free completion", () => {
  it("finishing POSTs converted + persona WITHOUT an arm or per-deal behavior", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, arm: "control", converted: true, amountPaise: 4000 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderGame();
    advanceToSession();
    // Claim the cheap deal so `converted` is true.
    fireEvent.click(screen.getByTestId("btc-claim-cheap"));
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("btc-finish"));
    });

    await vi.waitFor(() => expect(screen.getByTestId("btc-done")).toBeTruthy());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/game/study_beat_the_clock/submit");
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(sent.token).toBe("tok_test");
    expect(sent.converted).toBe(true);
    expect(sent.comprehensionChoice).toBe(BEAT_THE_CLOCK_COMPREHENSION.correctValue);
    expect(sent.persona).toMatchObject({
      budgetPressure: items[0]!.options[0]!.value,
    });
    // The browser MUST NOT send an arm (server assigns it) NOR the rich per-deal
    // behavior (deferred to #113/#114 — the payload shape is unchanged this ticket).
    expect("arm" in sent).toBe(false);
    expect("claims" in sent).toBe(false);
    expect("earnedPaise" in sent).toBe(false);
    expect("deals" in sent).toBe(false);
    expect("durationS" in sent).toBe(false);
  });

  it("converted is false when no deal was claimed", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, arm: "control", converted: false }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderGame();
    advanceToSession();
    await act(async () => {
      fireEvent.click(screen.getByTestId("btc-finish"));
    });
    await waitFor(() => expect(screen.getByTestId("btc-done")).toBeTruthy());
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((JSON.parse(init.body as string) as { converted: boolean }).converted).toBe(false);
  });
});

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}
