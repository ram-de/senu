import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_GUESS_THE_PRICE_PRODUCT,
  GUESS_THE_PRICE_COMPREHENSION,
  GUESS_THE_PRICE_PERSONA_ITEMS,
} from "@senu/core";
import { GuessThePriceGame } from "../components/GuessThePriceGame";

/**
 * Component test for the Guess-the-Price runtime UI. The contract this guards:
 *   • the PERSONA phase precedes the TRIAL (the contamination firewall) — the
 *     buy decision is unreachable until persona + comprehension are answered;
 *   • the buy choice POSTs to the submit route WITHOUT an `arm` (the server
 *     assigns it; the browser never holds it);
 *   • the anchor (manipulation) renders only when the server says `anchorShown`.
 */

afterEach(cleanup);

const items = [...GUESS_THE_PRICE_PERSONA_ITEMS];

function renderGame(anchorShown = false) {
  return render(
    <GuessThePriceGame
      studyId="study_guess_the_price"
      token="tok_test"
      anchorShown={anchorShown}
      anchorLabel={anchorShown ? "₹2,999" : null}
      product={DEFAULT_GUESS_THE_PRICE_PRODUCT}
      personaItems={items}
      comprehension={GUESS_THE_PRICE_COMPREHENSION}
    />,
  );
}

async function advanceToTrial() {
  fireEvent.click(screen.getByTestId("gtp-start"));
  // Persona phase is shown; the trial buy button is NOT present yet (firewall).
  expect(screen.getByTestId("gtp-persona")).toBeTruthy();
  expect(screen.queryByTestId("gtp-buy")).toBeNull();
  for (const item of items) {
    fireEvent.click(screen.getByTestId(`persona-${item.id}-${item.options[0]!.value}`));
  }
  fireEvent.click(screen.getByTestId("gtp-persona-next"));
  // Comprehension precedes the trial too.
  expect(screen.getByTestId("gtp-comprehension")).toBeTruthy();
  expect(screen.queryByTestId("gtp-buy")).toBeNull();
  fireEvent.click(
    screen.getByTestId(`comprehension-${GUESS_THE_PRICE_COMPREHENSION.correctValue}`),
  );
  fireEvent.click(screen.getByTestId("gtp-comprehension-next"));
  expect(screen.getByTestId("gtp-trial")).toBeTruthy();
}

describe("GuessThePriceGame — persona-before-trial firewall + arm-free submit", () => {
  it("does not reach the buy decision until persona + comprehension are done", async () => {
    renderGame();
    await advanceToTrial();
    expect(screen.getByTestId("gtp-buy")).toBeTruthy();
  });

  it("shows the price anchor only when the server says anchorShown", async () => {
    renderGame(false);
    await advanceToTrial();
    expect(screen.queryByTestId("gtp-anchor")).toBeNull();

    cleanup();
    renderGame(true);
    await advanceToTrial();
    expect(screen.getByTestId("gtp-anchor")).toBeTruthy();
  });

  it("buy POSTs to the submit route with persona+bought and WITHOUT an arm", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ ok: true, arm: "calm", amountPaise: 4000 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderGame(false);
    await advanceToTrial();
    fireEvent.click(screen.getByTestId("gtp-buy"));

    await waitFor(() => expect(screen.getByTestId("gtp-done")).toBeTruthy());

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("/game/study_guess_the_price/submit");
    const sent = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(sent.bought).toBe(true);
    expect(sent.token).toBe("tok_test");
    // The browser sends only the RAW comprehension CHOICE — the server grades it.
    // It must NOT assert a pass/fail itself, and must NOT send a duration.
    expect(sent.comprehensionChoice).toBe(GUESS_THE_PRICE_COMPREHENSION.correctValue);
    expect("comprehensionPass" in sent).toBe(false);
    expect("durationS" in sent).toBe(false);
    expect(sent.persona).toMatchObject({
      price_sensitivity: items[0]!.options[0]!.value,
    });
    // The browser MUST NOT send an arm — the server assigns it.
    expect("arm" in sent).toBe(false);

    vi.unstubAllGlobals();
  });
});

describe("GuessThePriceGame — posts task_completed to the Senu runner only after a confirmed submit (#103)", () => {
  it("posts {type:'task_completed'} to window.parent on a CONFIRMED submit (un-locks the runner CTA)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ ok: true, arm: "calm" })),
    );
    // The game is framed by the runner → window.parent !== window. Spy on the
    // parent's postMessage.
    const postSpy = vi.fn();
    const parentStub = { postMessage: postSpy } as unknown as Window;
    const parentSpy = vi
      .spyOn(window, "parent", "get")
      .mockReturnValue(parentStub);

    renderGame(false);
    await advanceToTrial();
    fireEvent.click(screen.getByTestId("gtp-buy"));
    await waitFor(() => expect(screen.getByTestId("gtp-done")).toBeTruthy());

    // Posted EXACTLY the completion signal the runner listens for — and only after
    // the server confirmed (the submit resolved ok). The runner still polls (§8.1).
    expect(postSpy).toHaveBeenCalledTimes(1);
    const [msg] = postSpy.mock.calls[0] as [{ type?: string }, string];
    expect(msg.type).toBe("task_completed");

    parentSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("does NOT post task_completed when the submit FAILS (no premature un-lock)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ ok: false, reason: "rejected" }),
      })),
    );
    const postSpy = vi.fn();
    const parentSpy = vi
      .spyOn(window, "parent", "get")
      .mockReturnValue({ postMessage: postSpy } as unknown as Window);

    renderGame(false);
    await advanceToTrial();
    fireEvent.click(screen.getByTestId("gtp-buy"));
    // The trial error surfaces; we never reach "done"...
    await waitFor(() => expect(screen.getByTestId("gtp-error")).toBeTruthy());
    expect(screen.queryByTestId("gtp-done")).toBeNull();
    // ...and CRUCIALLY no completion signal was posted to the parent.
    expect(postSpy).not.toHaveBeenCalled();

    parentSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as unknown as Response;
}
