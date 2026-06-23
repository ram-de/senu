import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TaskApp } from "../components/TaskApp.js";
import { TaskRunner } from "../components/TaskRunner.js";
import { PayoutSeal } from "../components/PayoutSeal.js";
import { translator } from "../lib/i18n.js";

const tr = translator("en");

afterEach(cleanup);

describe("TaskApp — task list render (DESIGN §6 step 5)", () => {
  beforeEach(() => {
    // /api/tasks/list returns one task; /api/earnings returns empty.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({
            ok: true,
            tasks: [
              {
                studyId: "study_1",
                title: "Split the Loot",
                pricePaise: 5000,
                rewardFormatted: "₹50.00",
                bonusPaise: 2000,
                bonusFormatted: "₹20.00",
                minTimeS: 60,
                approxMinutes: 1,
              },
            ],
          });
        }
        return jsonResponse({
          ok: true,
          totalEarnedFormatted: "₹0.00",
          totalConfirmedFormatted: "₹0.00",
          entries: [],
        });
      }),
    );
  });

  it("renders a feed header (confirmed paid total + verified-human chip), a 'N ready' section, and a task card with a marigold reward amount", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());
    expect(screen.getByText("Split the Loot")).toBeTruthy();

    // Feed header: confirmed/paid total is the screen's one legit payout-green (§9).
    expect(screen.getByTestId("feed-paid-total").textContent).toContain("₹0");
    // Verified-Human credential chip present (verified-blue, the one correct blue).
    expect(screen.getByTestId("verified-human-chip").textContent).toContain(
      "Verified Human",
    );
    // "Paid opportunities · 1 ready" — one non-full task in the stub.
    const section = screen.getByTestId("feed-section");
    expect(section.textContent).toContain("1");
    expect(section.textContent).toContain("ready");

    // Reward amount — marigold ink (.task-pay-amt), never payout-green.
    const amt = screen.getByTestId("reward-chip");
    expect(amt.textContent).toContain("₹50");
    expect(amt.className).toContain("task-pay-amt");
    expect(amt.className).not.toContain("payout");
  });

  it("surfaces the effort-bonus up front: a marigold bonus sub-line on the card + a prominent how-to-earn block on the brief (founder ask)", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());

    // (1) Card bonus — visible BEFORE opening, in the marigold payout block, never green.
    const bonusChip = screen.getByTestId("bonus-chip");
    expect(bonusChip.textContent).toContain("₹20.00");
    expect(bonusChip.textContent!.toLowerCase()).toContain("bonus");
    expect(bonusChip.className).not.toContain("payout");

    // (2) Open the brief → prominent bonus block with amount + what + how-to-earn.
    fireEvent.click(screen.getByTestId("task-card"));
    const block = await screen.findByTestId("brief-bonus");
    expect(block.textContent).toContain("₹20.00");
    expect(block.textContent).toContain("How to earn it");
    // The "how" describes genuine, controllable behaviours...
    expect(block.textContent).toContain("Read each question carefully");
    expect(block.textContent).toContain("Answer honestly");
    expect(block.textContent).toContain("Take your time");
    // ...and must NEVER reveal the covert attention checks (naming them defeats them).
    expect(block.textContent!.toLowerCase()).not.toContain("attention");
  });

  it("renders the mock-02 tab bar (Earn / Passbook / You) and switches tabs", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());
    // All three tabs present with the mock's labels.
    const earn = screen.getByRole("button", { name: /Earn/ });
    expect(earn.className).toContain("on"); // active tab on the feed
    expect(screen.getByRole("button", { name: /Passbook/ })).toBeTruthy();
    const you = screen.getByRole("button", { name: /You/ });
    // Switching to "You" leaves the feed (task card no longer rendered).
    fireEvent.click(you);
    await waitFor(() => expect(screen.queryByTestId("task-card")).toBeNull());
    // Back to "Earn" re-renders the feed.
    fireEvent.click(screen.getByRole("button", { name: /Earn/ }));
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());
  });
});

describe("TaskApp — full study greying (build: study budget cap)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({
            ok: true,
            tasks: [
              {
                studyId: "study_full",
                title: "Budget Filled Study",
                pricePaise: 5000,
                rewardFormatted: "₹50.00",
                minTimeS: 60,
                approxMinutes: 1,
                full: true,
              },
            ],
          });
        }
        return jsonResponse({
          ok: true,
          totalEarnedFormatted: "₹0.00",
          totalConfirmedFormatted: "₹0.00",
          entries: [],
        });
      }),
    );
  });

  it("greys a full card, disables it, shows a Full chip (no reward chip), and a calm notice on tap", async () => {
    render(<TaskApp tr={tr} name="" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());
    const card = screen.getByTestId("task-card") as HTMLButtonElement;
    // Full → disabled + greyed + "Full" chip, NOT the marigold reward chip.
    expect(card.disabled).toBe(true);
    expect(card.getAttribute("data-full")).toBe("true");
    expect(screen.getByTestId("full-chip").textContent).toContain("Full");
    expect(screen.queryByTestId("reward-chip")).toBeNull();
    // A disabled button won't fire onClick; the start() guard also short-circuits.
    // Assert the card simply never navigates into a brief (stays on the list).
    fireEvent.click(card);
    expect(screen.getByTestId("task-card")).toBeTruthy();
  });
});

describe("TaskApp — earnings tab payout-green rule (DESIGN §9)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({ ok: true, tasks: [] });
        }
        return jsonResponse({
          ok: true,
          totalEarnedFormatted: "₹90.00",
          totalConfirmedFormatted: "₹50.00",
          entries: [
            {
              completionId: "c1",
              studyTitle: "Mock Checkout",
              amountFormatted: "₹50.00",
              verifiedAt: new Date().toISOString(),
              payoutState: "paid",
              confirmed: true,
              utr: "UTR1",
              // Build #7: base paid, but the bonus is HELD for review — it must
              // render in ink, never payout-green (§9).
              bonus: {
                amountFormatted: "₹20.00",
                payoutState: "held",
                confirmed: false,
                held: true,
              },
            },
            {
              completionId: "c2",
              studyTitle: "Trust Game",
              amountFormatted: "₹40.00",
              verifiedAt: new Date().toISOString(),
              payoutState: "created",
              confirmed: false,
              utr: null,
              bonus: null,
            },
          ],
        });
      }),
    );
  });

  it("shows the green seal only on confirmed paid rows; in-flight rows render muted", async () => {
    render(<TaskApp tr={tr} name="" />);
    // Switch to the Earnings tab.
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    await waitFor(() =>
      expect(screen.getAllByTestId("tape-row").length).toBe(2),
    );
    const rows = screen.getAllByTestId("tape-row");
    // Paid row: amount NOT muted (payout-green class, no `pending`).
    const paidAmt = rows[0]!.querySelector(".amt")!;
    expect(paidAmt.className).not.toContain("pending");
    // In-flight row: amount muted + "on its way", seal pending (NOT green, §9).
    const pendingAmt = rows[1]!.querySelector(".amt")!;
    expect(pendingAmt.className).toContain("pending");
    expect(rows[1]!.querySelector(".tape-seal")!.className).toContain("pending");
    expect(rows[1]!.textContent).toContain("on its way");
  });

  it("renders a HELD bonus honestly: shown as effort bonus, ink (never green), 'pending review' (§9)", async () => {
    render(<TaskApp tr={tr} name="" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const bonusRow = await screen.findByTestId("tape-bonus-row");
    // It is NOT confirmed → its amount is muted ink, not payout-green.
    expect(bonusRow.getAttribute("data-confirmed")).toBe("false");
    expect(bonusRow.querySelector(".amt")!.className).toContain("pending");
    expect(bonusRow.textContent).toContain("₹20.00");
    expect(bonusRow.textContent).toContain("Effort bonus");
    expect(bonusRow.textContent).toContain("pending review");
  });
});

describe("TaskRunner — in-app overlay chrome (DESIGN §8.1)", () => {
  it("renders the Senu header, the secured iframe, and a calm reward reminder", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    expect(screen.getByText("Split the Loot")).toBeTruthy();
    expect(screen.getByText(/A SENU TASK · SECURED/)).toBeTruthy();
    const frame = screen.getByTestId("runner-frame") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toContain("participant_id=TOK");
    // Sandboxed first-party iframe (§8.1 / #12).
    expect(frame.getAttribute("sandbox")).toContain("allow-scripts");
    // Calm "₹X when you finish" reminder.
    expect(screen.getByText(/when you finish/)).toBeTruthy();
    // Head: title, calm count-up timer, and close are all present.
    expect(screen.getByLabelText("elapsed")).toBeTruthy();
    expect(screen.getByLabelText("Close task")).toBeTruthy();
  });

  it("surfaces the reward as a LOCKED pill in the head — pending, never payout-green (§9)", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹40.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    const locked = screen.getByTestId("runner-reward-locked");
    // The pill shows the amount + a lock glyph (reinforcing "not yet yours").
    expect(locked.textContent).toContain("₹40");
    expect(locked.textContent).toContain("🔒");
    // a11y (codex P2): aria-label REPLACES the visible child for SR users, so it
    // must carry the ₹ amount too — not just "locked until you finish".
    expect(locked.getAttribute("aria-label")).toContain("₹40");
    // §9: locked/pending reward must NOT be rendered with payout-green —
    // the class carries maroon-brand ink, never the .runner-reminder green-free
    // styling collides; assert it does NOT use a payout-green class hook.
    expect(locked.className).toContain("runner-reward-locked");
    expect(locked.className).not.toContain("payout");
  });

  it("renders the §8.1 completion-quality honesty note (payout only AFTER acceptance, no right answer)", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹40.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    const note = screen.getByTestId("runner-quality-note");
    expect(note.textContent).toContain("completion quality");
    expect(note.textContent).toContain("there's no right answer");
  });

  it("keeps the finish CTA and the new-tab escape hatch present together", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹40.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    expect(screen.getByText(/I've finished — check my work/)).toBeTruthy();
    expect(screen.getByTestId("runner-open-newtab")).toBeTruthy();
  });

  it("always offers an 'open in a new tab' escape hatch pointing at the launch URL (frame-block fallback)", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    const link = screen.getByTestId("runner-open-newtab") as HTMLAnchorElement;
    // Same launch URL the iframe uses (carries the S2S redirect) — opens in a new
    // tab so a task that refuses to embed still has a way through.
    expect(link.getAttribute("href")).toBe(
      "https://decisionlab.click/x?participant_id=TOK",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    // Security: no opener handle back to Senu.
    expect(link.getAttribute("rel")).toContain("noopener");
  });
});

describe("PayoutSeal — The Seal, earned vs paid (DESIGN §5 #1 / §9, redesign mock 04)", () => {
  it("confirms EARNED + 'sending…' (MAROON, no payout-green) when the payout is NOT yet paid", () => {
    render(
      <PayoutSeal
        tr={tr}
        taskTitle="Fair-split judgment"
        amountFormatted="₹50.00"
        confirmed={false}
        onContinue={() => {}}
      />,
    );
    expect(screen.getByTestId("payout-seal")).toBeTruthy();
    expect(screen.getByTestId("seal-amount").textContent).toContain("₹50");
    // §8.1 HONEST status: "Human verified · sending…" while unconfirmed —
    // and it must NEVER read "Paid" before the rupees land (§9).
    const status = screen.getByTestId("seal-row-status");
    expect(status.textContent).toContain("sending");
    expect(screen.getByTestId("seal-amount").textContent).not.toContain("Paid");
    expect(document.body.textContent).not.toContain("Paid");
    // The SEAL visual (rings/check/amount/status) is gated MAROON, not green (§9):
    // its wrapper carries data-confirmed=false.
    const sealWrap = screen
      .getByTestId("payout-seal")
      .closest("[data-confirmed]");
    expect(sealWrap?.getAttribute("data-confirmed")).toBe("false");
    // The status value row is NOT payout-green while sending.
    expect(status.querySelector(".seal-row-v")!.getAttribute("data-confirmed")).toBe(
      "false",
    );
  });

  it("reads 'Landed · your bank will confirm' and earns payout-green only when confirmed (§9)", () => {
    render(
      <PayoutSeal
        tr={tr}
        taskTitle="Fair-split judgment"
        amountFormatted="₹50.00"
        confirmed={true}
        onContinue={() => {}}
      />,
    );
    const status = screen.getByTestId("seal-row-status");
    expect(status.textContent).toContain("Landed");
    // Only now does the seal visual earn payout-green.
    const sealWrap = screen
      .getByTestId("payout-seal")
      .closest("[data-confirmed]");
    expect(sealWrap?.getAttribute("data-confirmed")).toBe("true");
    expect(status.querySelector(".seal-row-v")!.getAttribute("data-confirmed")).toBe(
      "true",
    );
  });

  it("shows the REAL task title as an honest receipt row, and fabricates NO 'Paid to' VPA / UTR row (§8.1)", () => {
    render(
      <PayoutSeal
        tr={tr}
        taskTitle="Fair-split judgment"
        amountFormatted="₹40.00"
        confirmed={true}
        onContinue={() => {}}
      />,
    );
    // The real task title row is present.
    const taskRow = screen.getByTestId("seal-row-task");
    expect(taskRow.textContent).toContain("Fair-split judgment");
    // The mock's PLACEHOLDER proof rows must NOT appear — the participant's VPA
    // and the UPI reference are not in scope, so we OMIT, never invent.
    expect(document.body.textContent).not.toContain("Paid to");
    expect(document.body.textContent).not.toContain("priya@oksbi");
    expect(document.body.textContent!.toUpperCase()).not.toContain("UTR");
    expect(document.body.textContent).not.toContain("4421");
    // No copy/share buttons (no real UTR to copy) — only "View passbook".
    expect(screen.getByTestId("seal-passbook").textContent).toContain(
      "View passbook",
    );
  });

  it("the seal motion (ring-press + gold foil) collapses under prefers-reduced-motion (§5)", () => {
    // The whole seal celebration must degrade to a crossfade for reduced-motion
    // users — assert globals.css carries the @media rule that zeroes the
    // press/foil and shows the static end-state.
    // vitest runs with cwd = apps/pwa (the package root).
    const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8");
    const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(block).toContain("animation: none");
    expect(block).toContain(".seal-press");
    expect(block).toContain(".seal-foil");
  });
});

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    async json() {
      return body;
    },
  } as unknown as Response;
}
