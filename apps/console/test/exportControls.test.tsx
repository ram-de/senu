import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ExportControls } from "../components/ExportControls.js";

afterEach(cleanup);

/**
 * One export button + a format picker (CSV panel vs JSON envelope), not two
 * buttons. The picker must route to the correct endpoint and must NOT offer JSON
 * when no behavior schema is bound — the envelope endpoint would 409, so an
 * unbound study truthfully shows CSV only.
 */

function downloadLink(): HTMLAnchorElement {
  return screen.getByTestId("export-download") as HTMLAnchorElement;
}
function formatSelect(): HTMLSelectElement {
  return screen.getByTestId("export-format") as HTMLSelectElement;
}

describe("ExportControls — one button, format picker", () => {
  it("defaults to the panel CSV endpoint", () => {
    render(<ExportControls studyId="study_1" hasBehaviorSchema />);
    expect(downloadLink().getAttribute("href")).toBe(
      "/api/operator/export?study=study_1&format=csv",
    );
  });

  it("selecting JSON routes to the envelope endpoint and names the download", () => {
    render(<ExportControls studyId="study_1" hasBehaviorSchema />);
    fireEvent.change(formatSelect(), { target: { value: "json" } });
    const link = downloadLink();
    expect(link.getAttribute("href")).toBe(
      "/api/operator/export?study=study_1&kind=envelope",
    );
    expect(link.getAttribute("download")).toBe("study_1-envelope.json");
  });

  it("CSV link carries no download attr (server sets Content-Disposition)", () => {
    render(<ExportControls studyId="study_1" hasBehaviorSchema />);
    expect(downloadLink().getAttribute("download")).toBeNull();
  });

  it("disables the JSON option when no behavior schema is bound", () => {
    render(<ExportControls studyId="study_1" hasBehaviorSchema={false} />);
    const jsonOption = screen.getByRole("option", {
      name: /JSON/,
    }) as HTMLOptionElement;
    expect(jsonOption.disabled).toBe(true);
    // Default stays CSV; the unbound study can never reach the 409 path.
    expect(downloadLink().getAttribute("href")).toBe(
      "/api/operator/export?study=study_1&format=csv",
    );
  });
});
