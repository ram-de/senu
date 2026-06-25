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
 *     completed deal's value into the honest running ₹ (clamped to floor/cap; an arm
 *     changes presentation, never the values);
 *   • the finish POSTs to the submit route WITHOUT an arm and WITHOUT a client amount
 *     — only `converted` + persona + the banked `claimedDealIds` (the choice-linked
 *     payout input the SERVER re-derives ₹ from, #113); the rich trace stays local.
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

describe("BeatTheClockGame — intro surfaces the upside before the timer (#129)", () => {
  it("states the guaranteed floor + the reachable cap up front", () => {
    renderGame(makeView({ payoutFloorPaise: 2000, payoutCapPaise: 6000 }));
    const upside = screen.getByTestId("btc-intro-upside");
    expect(upside.textContent!.toLowerCase()).toContain("guaranteed");
    expect(upside.textContent).toContain("₹20"); // floor
    expect(upside.textContent).toContain("₹60"); // cap
    expect(upside.textContent!.toLowerCase()).toContain("up to");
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
  it("banks a deal's value into the honest running ₹ when its countdown completes", () => {
    vi.useFakeTimers();
    renderGame();
    advanceToSession();
    // The running figure starts at the guaranteed FLOOR (₹20) — cold-start trust,
    // and an honest mirror of the server's clamp(Σ, [floor, cap]).
    expect(screen.getByTestId("btc-earned").textContent).toContain("₹20");

    fireEvent.click(screen.getByTestId("btc-claim-cheap"));
    // The active claim shows a progress bar + a "…" claim label.
    expect(screen.getByTestId("btc-progress-cheap")).toBeTruthy();

    // Drive the shared clock past the 2s cheap-deal countdown (+ slack).
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    // The deal (₹4) banked → raw Σ 400 is still below the ₹20 floor, so the honest
    // running figure STAYS at the floor (it never shows more than the payout pays).
    expect(screen.getByTestId("btc-earned").textContent).toContain("₹20");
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

describe("BeatTheClockGame — honest monetary UX (choice-linked payout, #113)", () => {
  it("shows the running ₹ with the guaranteed floor, never exceeding the cap", () => {
    vi.useFakeTimers();
    renderGame(
      makeView({
        // A tiny cap so banking real value can hit it deterministically.
        payoutFloorPaise: 0,
        payoutCapPaise: 500,
        deals: resolveBeatTheClockDeals(
          [
            { id: "cheap", name: { en: "Cheap" }, emoji: "⚡", valuePaise: 400, timeCostS: 2 },
            { id: "mid", name: { en: "Mid" }, emoji: "✨", valuePaise: 600, timeCostS: 3 },
          ],
          { sortMode: "value", timerStyle: "calm" },
        ),
      }),
    );
    advanceToSession();
    // Floor 0 → starts at ₹0.
    expect(screen.getByTestId("btc-earned").textContent).toContain("₹0");
    // Bank the cheap deal (₹4) → running figure is ₹4 (inside [0, 5]).
    fireEvent.click(screen.getByTestId("btc-claim-cheap"));
    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(screen.getByTestId("btc-earned").textContent).toContain("₹4");
    // Bank the mid deal (₹6) → raw Σ ₹10 exceeds the ₹5 cap → figure clamps to ₹5
    // (the UI never promises more than the completion path pays — the hard cap).
    fireEvent.click(screen.getByTestId("btc-claim-mid"));
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(screen.getByTestId("btc-earned").textContent).toContain("₹5");
  });

  it("the done screen stays generic (no fictional 'you earned ₹X' claim)", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, converted: false }));
    vi.stubGlobal("fetch", fetchMock);
    renderGame();
    advanceToSession();
    await act(async () => {
      fireEvent.click(screen.getByTestId("btc-finish"));
    });
    await waitFor(() => expect(screen.getByTestId("btc-done")).toBeTruthy());
    expect(screen.getByTestId("btc-done").textContent ?? "").not.toMatch(/you earned/i);
  });
});

describe("BeatTheClockGame — finish posts the arm-free, choice-linked completion", () => {
  it("finishing POSTs converted + persona + claimedDealIds, WITHOUT an arm/amount/rich trace", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, converted: true, amountPaise: 2000 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderGame();
    advanceToSession();
    // Claim the cheap deal so `converted` is true + it rides claimedDealIds.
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
    // The CHOICE-LINKED payout input: the banked deal ids (#113). The server
    // RE-DERIVES ₹ from these — the client sends NO amount.
    expect(sent.claimedDealIds).toEqual(["cheap"]);
    // The browser MUST NOT send an arm (server assigns it), NOR a client AMOUNT (the
    // server re-derives it), NOR the rich per-deal trace (order/timing — #114).
    expect("arm" in sent).toBe(false);
    expect("amountPaise" in sent).toBe(false);
    expect("earnedPaise" in sent).toBe(false);
    expect("claims" in sent).toBe(false);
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
    const sent = JSON.parse(init.body as string) as {
      converted: boolean;
      claimedDealIds: string[];
    };
    expect(sent.converted).toBe(false);
    // No claims banked → empty claimedDealIds → the server pays the guaranteed floor.
    expect(sent.claimedDealIds).toEqual([]);
  });
});

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}
