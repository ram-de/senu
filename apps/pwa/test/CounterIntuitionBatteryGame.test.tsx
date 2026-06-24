import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COUNTER_INTUITION_BATTERY_COMPREHENSION,
  COUNTER_INTUITION_BATTERY_PERSONA_ITEMS,
  assignBatteryItemArm,
  resolveBatteryItemView,
  COUNTER_INTUITION_BATTERY_ITEMS_V1,
  type BatteryItemView,
} from "@senu/core";
import { CounterIntuitionBatteryGame } from "../components/CounterIntuitionBatteryGame";

/**
 * Component test for the Counter-Intuition Battery runtime UI. The contract this
 * guards:
 *   • the PERSONA phase precedes the ITEMS (the contamination firewall) — the first
 *     item is unreachable until persona + comprehension are answered;
 *   • all 6 items render in sequence, each from the SERVER-resolved arm copy;
 *   • the final submit POSTs `{token, persona, comprehensionChoice, outcomes:[…]}`
 *     with NO arms — the server re-derives each item's arm from the token.
 */

afterEach(cleanup);

const TOKEN = "tok_render";
const personaItems = [...COUNTER_INTUITION_BATTERY_PERSONA_ITEMS];

// The SERVER-resolved views the page would pass (arm copy + choices, shuffled). We
// reconstruct them here deterministically from the token (the page does this).
const views: BatteryItemView[] = COUNTER_INTUITION_BATTERY_ITEMS_V1.map((item) =>
  resolveBatteryItemView(item, assignBatteryItemArm(TOKEN, item.id)),
);

function renderGame() {
  return render(
    <CounterIntuitionBatteryGame
      studyId="study_counter_intuition_battery"
      token={TOKEN}
      items={views}
      personaItems={personaItems}
      comprehension={COUNTER_INTUITION_BATTERY_COMPREHENSION}
    />,
  );
}

function answerPersonaAndComprehension() {
  fireEvent.click(screen.getByTestId("battery-start"));
  expect(screen.getByTestId("battery-persona")).toBeTruthy();
  // No item is reachable yet (firewall).
  expect(screen.queryByTestId(`battery-item-${views[0]!.id}`)).toBeNull();
  for (const item of personaItems) {
    fireEvent.click(
      screen.getByTestId(`persona-${item.id}-${item.options[0]!.value}`),
    );
  }
  fireEvent.click(screen.getByTestId("battery-persona-next"));
  expect(screen.getByTestId("battery-comprehension")).toBeTruthy();
  fireEvent.click(
    screen.getByTestId(
      `comprehension-${COUNTER_INTUITION_BATTERY_COMPREHENSION.correctValue}`,
    ),
  );
  fireEvent.click(screen.getByTestId("battery-comprehension-next"));
}

describe("CounterIntuitionBatteryGame — firewall + arm-free N-outcome submit", () => {
  it("does not reach the first item until persona + comprehension are done", () => {
    renderGame();
    answerPersonaAndComprehension();
    expect(screen.getByTestId(`battery-item-${views[0]!.id}`)).toBeTruthy();
  });

  it("walks all 6 items and posts an arm-free N-outcome body on finish", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ ok: true, arm: "battery", itemCount: 6 }), {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    renderGame();
    answerPersonaAndComprehension();

    // Click the first choice of each item, advancing through all 6.
    for (let i = 0; i < views.length; i++) {
      const v = views[i]!;
      expect(screen.getByTestId(`battery-item-${v.id}`)).toBeTruthy();
      fireEvent.click(screen.getByTestId(`item-${v.id}-${v.choices[0]!.value}`));
      fireEvent.click(screen.getByTestId(`battery-item-next-${v.id}`));
    }

    await waitFor(() => expect(screen.getByTestId("battery-done")).toBeTruthy());

    // Exactly one submit POST, carrying persona + comprehensionChoice + 6 outcomes,
    // and NO arms (the server assigns them).
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    const body = JSON.parse((init as RequestInit).body as string) as {
      token: string;
      persona: Record<string, string>;
      comprehensionChoice: string;
      outcomes: { item_id: string; value: string }[];
      arm?: unknown;
    };
    expect(body.token).toBe(TOKEN);
    expect(body.comprehensionChoice).toBe(
      COUNTER_INTUITION_BATTERY_COMPREHENSION.correctValue,
    );
    expect(body.outcomes).toHaveLength(6);
    expect(body.outcomes.map((o) => o.item_id).sort()).toEqual(
      views.map((v) => v.id).sort(),
    );
    // The client holds NO arm — neither top-level nor per-item.
    expect(body.arm).toBeUndefined();
    for (const o of body.outcomes) {
      expect(o).not.toHaveProperty("arm");
    }

    vi.unstubAllGlobals();
  });

  it("shows the SERVER-resolved arm copy for each item (control or treatment copy)", () => {
    renderGame();
    answerPersonaAndComprehension();
    const first = views[0]!;
    // The rendered prompt carries the resolved arm's copy (multi-line copy is
    // rendered with `white-space: pre-line`, so match a normalized substring).
    const firstLine = first.copy.split("\n")[0]!;
    const prompt = screen.getByTestId(`battery-item-${first.id}`);
    expect(prompt.textContent).toContain(firstLine);
  });
});

function walkAllItems() {
  for (let i = 0; i < views.length; i++) {
    const v = views[i]!;
    fireEvent.click(screen.getByTestId(`item-${v.id}-${v.choices[0]!.value}`));
    fireEvent.click(screen.getByTestId(`battery-item-next-${v.id}`));
  }
}

describe("CounterIntuitionBatteryGame — posts task_completed to the runner only after a confirmed submit (#103)", () => {
  it("posts {type:'task_completed'} to window.parent on a CONFIRMED submit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, arm: "battery" }), {
            status: 200,
          }),
      ),
    );
    const postSpy = vi.fn();
    const parentSpy = vi
      .spyOn(window, "parent", "get")
      .mockReturnValue({ postMessage: postSpy } as unknown as Window);

    renderGame();
    answerPersonaAndComprehension();
    walkAllItems();
    await waitFor(() => expect(screen.getByTestId("battery-done")).toBeTruthy());

    expect(postSpy).toHaveBeenCalledTimes(1);
    const [msg] = postSpy.mock.calls[0] as [{ type?: string }, string];
    expect(msg.type).toBe("task_completed");

    parentSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("does NOT post task_completed when the final submit FAILS (no premature un-lock)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, reason: "rejected" }), {
            status: 400,
          }),
      ),
    );
    const postSpy = vi.fn();
    const parentSpy = vi
      .spyOn(window, "parent", "get")
      .mockReturnValue({ postMessage: postSpy } as unknown as Window);

    renderGame();
    answerPersonaAndComprehension();
    walkAllItems();
    await waitFor(() => expect(screen.getByTestId("battery-error")).toBeTruthy());
    expect(screen.queryByTestId("battery-done")).toBeNull();
    expect(postSpy).not.toHaveBeenCalled();

    parentSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});
