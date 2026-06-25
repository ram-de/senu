import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

describe("TaskApp — variable-payout RANGE for Beat the Clock (#129)", () => {
  beforeEach(() => {
    // A variable-payout study: floor ₹20 (= pricePaise), cap ₹60. The API marks it
    // variablePayout and carries the formatted floor/cap.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({
            ok: true,
            tasks: [
              {
                studyId: "btc_1",
                title: "Beat the Clock",
                pricePaise: 2000,
                rewardFormatted: "₹20.00",
                bonusPaise: 0,
                bonusFormatted: null,
                variablePayout: true,
                rewardMinPaise: 2000,
                rewardMaxPaise: 6000,
                rewardMinFormatted: "₹20.00",
                rewardMaxFormatted: "₹60.00",
                minTimeS: 300,
                approxMinutes: 5,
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

  it("shows a ₹20–₹60 RANGE + 'guaranteed · up to' sub-label on the card (not a flat ₹20), in marigold ink — never payout-green (§9)", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());

    // The RANGE chip replaces the flat reward chip for a variable-payout study.
    expect(screen.queryByTestId("reward-chip")).toBeNull();
    const range = screen.getByTestId("reward-range-chip");
    expect(range.textContent).toContain("₹20.00");
    expect(range.textContent).toContain("₹60.00");
    expect(range.textContent).toContain("–");
    // Marigold ink, never payout-green (§9 — nothing confirmed at the list stage).
    expect(range.className).toContain("task-pay-amt");
    expect(range.className).not.toContain("payout");

    // Sub-label communicates the floor as guaranteed and the cap as the upside.
    const sub = screen.getByTestId("reward-range-sub");
    expect(sub.textContent!.toLowerCase()).toContain("guaranteed");
    expect(sub.textContent).toContain("₹20.00");
    expect(sub.textContent).toContain("₹60.00");
  });

  it("on the brief, labels the earn figure as a guaranteed RANGE with an 'up to ₹60' hint (upside salient before play)", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    await waitFor(() => expect(screen.getByTestId("task-card")).toBeTruthy());
    fireEvent.click(screen.getByTestId("task-card"));

    const amt = await screen.findByTestId("brief-earn-amt");
    expect(amt.textContent).toContain("₹20.00");
    expect(amt.textContent).toContain("₹60.00");
    const hint = screen.getByTestId("brief-earn-hint");
    expect(hint.textContent).toContain("₹60.00");
    expect(hint.textContent!.toLowerCase()).toContain("up to");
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
    // Paid row: amount NOT muted (payout-green class, no `pending`) AND surfaces
    // its REAL UTR + "landed" tag (PR6 mock 05 row meta, §9 verifiability).
    const paidAmt = rows[0]!.querySelector(".amt")!;
    expect(paidAmt.className).not.toContain("pending");
    expect(rows[0]!.textContent).toContain("UTR1");
    expect(rows[0]!.textContent).toContain("landed");
    // In-flight row: amount muted, seal pending (NOT green, §9), no fabricated
    // UTR. payoutState "created" = RELEASED + settling → honest "on its way",
    // NOT "quality review" (that copy is reserved for genuinely held rows).
    const pendingAmt = rows[1]!.querySelector(".amt")!;
    expect(pendingAmt.className).toContain("pending");
    expect(rows[1]!.querySelector(".tape-seal")!.className).toContain("pending");
    expect(rows[1]!.textContent).toContain("on its way");
    expect(rows[1]!.textContent).not.toContain("quality review");
    // The in-flight row carries NO UTR (none exists yet) — never invented.
    expect(rows[1]!.textContent).not.toContain("UTR");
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

describe("TaskApp — passbook status honesty (codex P2 regressions)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({ ok: true, tasks: [] });
        }
        return jsonResponse({
          ok: true,
          totalEarnedFormatted: "₹110.00",
          totalConfirmedFormatted: "₹75.00",
          entries: [
            {
              // Base PAID with a settled bonus that ALSO carries its own UTR —
              // the confirmed bonus row must surface that UTR so the legend's
              // "confirmed rows carry a UTR" promise holds for the bonus leg.
              completionId: "c1",
              studyTitle: "Fair-split game",
              amountFormatted: "₹55.00",
              verifiedAt: new Date().toISOString(),
              payoutState: "paid",
              confirmed: true,
              utr: "BASE4421",
              bonus: {
                amountFormatted: "₹15.00",
                payoutState: "paid",
                confirmed: true,
                held: false,
                utr: "BONUS8830",
              },
            },
            {
              // Base genuinely HELD for review → "quality review" (NOT "on its
              // way"); that copy is reserved for truly-held rows.
              completionId: "c2",
              studyTitle: "Open-text",
              amountFormatted: "₹28.00",
              verifiedAt: new Date().toISOString(),
              payoutState: "held",
              confirmed: false,
              utr: null,
              bonus: null,
            },
          ],
        });
      }),
    );
  });

  it("shows the confirmed bonus row's real UTR (legend honesty) and labels a held base row 'quality review' (not 'on its way')", async () => {
    render(<TaskApp tr={tr} name="" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    // Confirmed bonus row surfaces its OWN UTR (the codex-flagged gap).
    const bonusRow = await screen.findByTestId("tape-bonus-row");
    expect(bonusRow.getAttribute("data-confirmed")).toBe("true");
    expect(bonusRow.textContent).toContain("BONUS8830");
    // The held base row reads "quality review", never "on its way".
    const rows = screen.getAllByTestId("tape-row");
    const heldRow = rows.find((r) => r.textContent?.includes("Open-text"))!;
    expect(heldRow.textContent).toContain("quality review");
    expect(heldRow.textContent).not.toContain("on its way");
  });
});

describe("TaskApp — credential pride sentence with no earnings yet (codex P2)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({ ok: true, tasks: [] });
        }
        // /api/earnings + /api/profile both fail → earnings stays null.
        return jsonResponse({ ok: false });
      }),
    );
  });

  it("falls back to ₹0 in the pride sentence instead of dangling copy when earnings haven't loaded", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const pride = await screen.findByTestId("cred-pride");
    // The amount slot resolves to ₹0 — never a sentence ending in "earned ."
    expect(pride.textContent).toContain("₹0");
    expect(pride.textContent).not.toMatch(/earned\s*\.\s*$/);
  });
});

describe("TaskApp — Verified-Human Passbook credential (PR6 mock 05, §9)", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({ ok: true, tasks: [] });
        }
        // The credential card fetches /api/profile for the REAL member-since.
        if (url.startsWith("/api/profile")) {
          return jsonResponse({
            ok: true,
            profile: {
              college: null,
              collegeType: null,
              year: null,
              city: null,
              lang: null,
              trustTier: null,
              admissionStatus: "admitted",
              alertsOptIn: false,
              createdAt: "2026-03-14T00:00:00.000Z",
            },
          });
        }
        return jsonResponse({
          ok: true,
          // earned (incl. in-flight) ≠ confirmed/landed — the two figures differ,
          // which is honest (§9). Earned is ink/maroon; paid is payout-green.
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
              utr: "UTR-REAL-1",
              bonus: null,
            },
          ],
        });
      }),
    );
  });

  it("renders the credential card with the REAL name + initials (no invented identity)", async () => {
    render(<TaskApp tr={tr} name="Karthik Raja" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const card = await screen.findByTestId("cred-card");
    // The participant's REAL name, verbatim — never the mock placeholder.
    expect(screen.getByTestId("cred-name").textContent).toBe("Karthik Raja");
    expect(card.textContent).not.toContain("Priya Murugan");
    // Initials derived from the real name (first + last word).
    expect(card.querySelector(".cred-seal")!.textContent).toBe("KR");
    // Verified-Human credential line present (verified-blue, the one correct blue).
    expect(screen.getByTestId("cred-verified").textContent).toContain(
      "Verified Human",
    );
  });

  it("falls back gracefully on an empty name — no initials, no invented name", async () => {
    render(<TaskApp tr={tr} name="" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const card = await screen.findByTestId("cred-card");
    // No name node, no seal, and certainly no placeholder identity.
    expect(card.querySelector(".cred-nm")).toBeNull();
    expect(card.querySelector(".cred-seal")).toBeNull();
    expect(card.textContent).not.toContain("Priya Murugan");
    // Still a valid credential — "Verified Human" stands on its own.
    expect(screen.getByTestId("cred-verified").textContent).toContain(
      "Verified Human",
    );
  });

  it("shows the REAL member-since date, never the 'Mar 2026' placeholder fabrication", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    // createdAt 2026-03-14 → "Mar 2026" by formatting REAL data (not a guess).
    await waitFor(() =>
      expect(screen.getByTestId("cred-verified").textContent).toContain(
        "since Mar 2026",
      ),
    );
  });

  it("renders the pride EARNED figure in ink/maroon (.cred-earned), NEVER payout-green (§9)", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const earned = await screen.findByTestId("cred-earned");
    // The EARNED figure = totalEarned (incl. in-flight), in the maroon class.
    expect(earned.textContent).toBe("₹90.00");
    expect(earned.className).toContain("cred-earned");
    // It must NOT carry the payout-green class used for landed money.
    expect(earned.className).not.toContain("amt");
    expect(earned.className).not.toContain("payout");
  });

  it("total-paid block uses totalConfirmed (landed) in payout-green, distinct from earned (§9)", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const paid = await screen.findByTestId("passbook-paid");
    // Landed money = totalConfirmed (₹50), NOT the earned ₹90 — figures differ.
    expect(paid.querySelector(".v")!.textContent).toBe("₹50.00");
    expect(paid.textContent).toContain("all paid to your UPI");
  });

  it("surfaces the REAL UTR on the confirmed row and shows the colour legend", async () => {
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /Passbook/ }));
    const row = (await screen.findAllByTestId("tape-row"))[0]!;
    // The confirmed row carries its REAL UTR (verifiable), tagged "landed".
    expect(row.textContent).toContain("UTR-REAL-1");
    expect(row.textContent).toContain("landed");
    // The legend explains the colour code truthfully.
    const legend = screen.getByTestId("passbook-legend");
    expect(legend.textContent).toContain("Green = landed");
    expect(legend.textContent).toContain("in review");
    expect(legend.textContent).toContain("UTR you can check yourself");
  });
});

describe("TaskApp — Profile member-since never renders the epoch", () => {
  // The memory store can surface a synthetic ordering-clock timestamp (≈ Unix
  // epoch). The Profile screen must show "Not set", never "31 Dec 1969".
  function stubProfile(createdAt: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.startsWith("/api/tasks/list")) {
          return jsonResponse({ ok: true, tasks: [] });
        }
        if (url.startsWith("/api/profile")) {
          return jsonResponse({
            ok: true,
            profile: {
              college: "PEC",
              collegeType: "engineering",
              year: 2,
              city: "Chennai",
              lang: "en",
              trustTier: null,
              admissionStatus: "admitted",
              alertsOptIn: true,
              createdAt,
            },
          });
        }
        return jsonResponse({ ok: true, entries: [] });
      }),
    );
  }

  function memberSinceValue(): string {
    // The "Member since" row: find its label, read the sibling value cell.
    const row = screen.getByText("Member since").closest(".profile-row")!;
    return row.querySelector(".v")!.textContent ?? "";
  }

  it("shows 'Not set' (not 31 Dec 1969) when createdAt is the epoch", async () => {
    stubProfile(new Date(1).toISOString()); // 1970-01-01T00:00:00.001Z
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /You/ }));
    await screen.findByText("Member since");
    const v = memberSinceValue();
    expect(v).toBe("Not set");
    expect(v).not.toContain("1969");
    expect(v).not.toContain("1970");
  });

  it("shows the real formatted date for a plausible createdAt", async () => {
    stubProfile("2026-03-14T00:00:00.000Z");
    render(<TaskApp tr={tr} name="Karthik" />);
    fireEvent.click(screen.getByRole("button", { name: /You/ }));
    await screen.findByText("Member since");
    const v = memberSinceValue();
    expect(v).toContain("2026");
    expect(v).toContain("Mar");
    expect(v).not.toBe("Not set");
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

  it("for a variable-payout (Beat the Clock) study: the chip shows the guaranteed floor + the footer frames the upside (up to ₹60), never a flat number (#129)", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Beat the Clock"
        reward="₹20.00"
        variablePayout
        rewardMaxFormatted="₹60.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    // Header chip: the GUARANTEED floor, marked as a variable-payout chip, locked.
    const locked = screen.getByTestId("runner-reward-locked");
    expect(locked.getAttribute("data-variable-payout")).toBe("true");
    expect(locked.textContent).toContain("₹20");
    // a11y label uses the guaranteed-reward range copy.
    expect(locked.getAttribute("aria-label")!.toLowerCase()).toContain("guaranteed");
    // Footer reminder frames the UPSIDE (up to ₹60), not a flat "₹20 when you finish".
    const reminder = screen.getByTestId("runner-reminder");
    expect(reminder.textContent).toContain("₹60.00");
    expect(reminder.textContent!.toLowerCase()).toContain("up to");
    // Still no payout-green mid-task (§9).
    expect(locked.className).not.toContain("payout");
  });

  it("a FLAT study renders the runner reminder byte-identical (no range copy, #129)", () => {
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
    // No variable-payout marker, and no variable-only test hook — the flat reminder
    // DOM is byte-identical to before (#129 guardrail).
    const locked = screen.getByTestId("runner-reward-locked");
    expect(locked.getAttribute("data-variable-payout")).toBeNull();
    expect(screen.queryByTestId("runner-reminder")).toBeNull();
    // The flat reminder is the unchanged "₹40 when you finish".
    expect(screen.getByText(/when you finish/)).toBeTruthy();
    expect(document.body.textContent!.toLowerCase()).not.toContain("up to");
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

describe("TaskRunner — finish CTA gating until the study signals completion (#103)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("locks the finish CTA (disabled, de-emphasised, helper hint) before any signal", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        readyAfterMs={20_000}
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    const cta = screen.getByTestId("runner-done-cta") as HTMLButtonElement;
    // Disabled + de-emphasised (ghost, NOT primary/secondary) + a helper hint telling
    // the participant the button isn't dead — it un-locks when the task is finishable.
    expect(cta.disabled).toBe(true);
    expect(cta.getAttribute("data-ready")).toBe("false");
    expect(cta.getAttribute("data-ready-reason")).toBe("locked");
    expect(cta.className).toContain("btn-ghost");
    expect(cta.className).not.toContain("btn-primary");
    expect(cta.className).not.toContain("btn-secondary");
    expect(screen.getByTestId("runner-finish-hint").textContent).toContain(
      "Finish the task above to unlock",
    );
  });

  it("a `task_completed` postMessage un-locks the CTA AND auto-advances (return signal preserved)", async () => {
    const onFinished = vi.fn();
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        readyAfterMs={20_000}
        onClose={() => {}}
        onFinished={onFinished}
      />,
    );
    expect((screen.getByTestId("runner-done-cta") as HTMLButtonElement).disabled).toBe(
      true,
    );

    // The embedded task posts completion → the listener fires.
    fireEvent(window, new MessageEvent("message", { data: { type: "task_completed" } }));

    // Auto-advance (the existing return signal) still fires...
    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    // ...and the CTA is now the un-locked PRIMARY (reason "completed"), no longer
    // disabled/hinted, with the genuine-completion copy (NOT the fallback copy).
    const cta = screen.getByTestId("runner-done-cta") as HTMLButtonElement;
    expect(cta.disabled).toBe(false);
    expect(cta.getAttribute("data-ready")).toBe("true");
    expect(cta.getAttribute("data-ready-reason")).toBe("completed");
    expect(cta.className).toContain("btn-primary");
    expect(cta.className).not.toContain("btn-secondary");
    expect(cta.textContent).toContain("I've finished — check my work");
    expect(cta.textContent).not.toContain("another tab");
    expect(screen.queryByTestId("runner-finish-hint")).toBeNull();
  });

  it("a non-completion postMessage does NOT un-lock the CTA (data-shape guard)", () => {
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        readyAfterMs={20_000}
        onClose={() => {}}
        onFinished={() => {}}
      />,
    );
    fireEvent(window, new MessageEvent("message", { data: { type: "noise" } }));
    fireEvent(window, new MessageEvent("message", { data: "garbage" }));
    expect((screen.getByTestId("runner-done-cta") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("the FALLBACK grace timer un-locks a SECONDARY new-tab CTA with NO signal (unknown host never soft-locks)", () => {
    vi.useFakeTimers();
    try {
      render(
        <TaskRunner
          tr={tr}
          title="Split the Loot"
          reward="₹50.00"
          launchUrl="https://decisionlab.click/x?participant_id=TOK"
          readyAfterMs={20_000}
          onClose={() => {}}
          onFinished={() => {}}
        />,
      );
      // Still locked before the floor elapses.
      expect(
        (screen.getByTestId("runner-done-cta") as HTMLButtonElement).disabled,
      ).toBe(true);
      // Cross the effort floor — the fallback flips it ready WITHOUT any postMessage.
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      const cta = screen.getByTestId("runner-done-cta") as HTMLButtonElement;
      // Enabled, but reason "fallback": SECONDARY (NOT primary, NOT the locked ghost)
      // with the new-tab-framed copy — never the confident genuine-completion CTA.
      expect(cta.disabled).toBe(false);
      expect(cta.getAttribute("data-ready")).toBe("true");
      expect(cta.getAttribute("data-ready-reason")).toBe("fallback");
      expect(cta.className).toContain("btn-secondary");
      expect(cta.className).not.toContain("btn-primary");
      expect(cta.textContent).toContain("Finished in another tab?");
      expect(cta.textContent).not.toContain("I've finished — check my work");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a `task_completed` arriving AFTER the fallback UPGRADES fallback → completed (primary, never downgrades)", () => {
    vi.useFakeTimers();
    try {
      const onFinished = vi.fn();
      render(
        <TaskRunner
          tr={tr}
          title="Split the Loot"
          reward="₹50.00"
          launchUrl="https://decisionlab.click/x?participant_id=TOK"
          readyAfterMs={20_000}
          onClose={() => {}}
          onFinished={onFinished}
        />,
      );
      // Fallback elapses first → secondary new-tab CTA.
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      let cta = screen.getByTestId("runner-done-cta") as HTMLButtonElement;
      expect(cta.getAttribute("data-ready-reason")).toBe("fallback");
      // Then a genuine completion arrives → UPGRADE to primary (also auto-advances).
      act(() => {
        fireEvent(
          window,
          new MessageEvent("message", { data: { type: "task_completed" } }),
        );
      });
      cta = screen.getByTestId("runner-done-cta") as HTMLButtonElement;
      expect(cta.getAttribute("data-ready-reason")).toBe("completed");
      expect(cta.className).toContain("btn-primary");
      expect(cta.className).not.toContain("btn-secondary");
      expect(cta.textContent).toContain("I've finished — check my work");
      expect(onFinished).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to a default grace window when no effort floor is provided (still no soft-lock)", () => {
    vi.useFakeTimers();
    try {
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
      expect(
        (screen.getByTestId("runner-done-cta") as HTMLButtonElement).disabled,
      ).toBe(true);
      // The DEFAULT_READY_FALLBACK_MS constant (~20s) still un-locks it.
      act(() => {
        vi.advanceTimersByTime(20_000);
      });
      expect(
        (screen.getByTestId("runner-done-cta") as HTMLButtonElement).disabled,
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("un-locked, the finish CTA still only POLLS via onFinished — never a payout shortcut (§8.1)", () => {
    const onFinished = vi.fn();
    render(
      <TaskRunner
        tr={tr}
        title="Split the Loot"
        reward="₹50.00"
        launchUrl="https://decisionlab.click/x?participant_id=TOK"
        readyAfterMs={20_000}
        onClose={() => {}}
        onFinished={onFinished}
      />,
    );
    // Un-lock via the completion signal, which also auto-advances once.
    fireEvent(window, new MessageEvent("message", { data: { type: "task_completed" } }));
    expect(onFinished).toHaveBeenCalledTimes(1);
    // Tapping the now-enabled CTA invokes onFinished again — the SAME poll path,
    // no separate completion/credit hook exists on the runner.
    fireEvent.click(screen.getByTestId("runner-done-cta"));
    expect(onFinished).toHaveBeenCalledTimes(2);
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
