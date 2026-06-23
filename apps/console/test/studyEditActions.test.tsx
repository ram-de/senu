import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StudyEditActions } from "../components/StudyEditActions.js";

afterEach(cleanup);

/**
 * The console form must MIRROR the server integrity gate (#68): term fields
 * (task/money/arm) freeze whenever data exists OR an attempt is in flight, but
 * Delete stays offered while the study has zero completions (it cleans up the
 * live attempts). These render tests pin that affordance so the form never
 * presents an edit the API will bounce with `frozen_field`.
 */

const study = {
  id: "study_1",
  name: "RT",
  title: "rt",
  mode: "data_collection" as const,
  taskUrl: "https://decisionlab.click/x",
  pricePaise: "3000",
  bonusPaise: "0",
  armField: null,
  armValues: null,
  minTimeS: 60,
  targetCompletions: null as number | null,
};

function taskUrlInput(container: HTMLElement): HTMLInputElement {
  return container.querySelector("#edit-taskUrl") as HTMLInputElement;
}

describe("StudyEditActions — gate mirror", () => {
  it("0 completions, 0 live attempts → fully editable + deletable, no note", () => {
    const { container } = render(
      <StudyEditActions study={study} completions={0} liveAttempts={0} />,
    );
    expect(taskUrlInput(container).disabled).toBe(false);
    expect(screen.getByTestId("study-delete-btn")).toBeTruthy();
    expect(screen.queryByTestId("study-edit-frozen-note")).toBeNull();
  });

  it("0 completions but a live attempt → terms frozen, note shown, STILL deletable", () => {
    const { container } = render(
      <StudyEditActions study={study} completions={0} liveAttempts={2} />,
    );
    expect(taskUrlInput(container).disabled).toBe(true);
    const note = screen.getByTestId("study-edit-frozen-note");
    expect(note.textContent).toMatch(/currently doing this task/);
    // Delete is NOT hidden by live attempts — it voids them.
    expect(screen.getByTestId("study-delete-btn")).toBeTruthy();
  });

  it("≥1 completion → terms frozen, completion-count note, delete HIDDEN", () => {
    const { container } = render(
      <StudyEditActions study={study} completions={3} liveAttempts={0} />,
    );
    expect(taskUrlInput(container).disabled).toBe(true);
    const note = screen.getByTestId("study-edit-frozen-note");
    expect(note.textContent).toMatch(/3 completions/);
    expect(screen.queryByTestId("study-delete-btn")).toBeNull();
  });
});
