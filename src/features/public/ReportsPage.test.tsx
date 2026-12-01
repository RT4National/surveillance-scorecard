// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { publicationExportCopy } from "../../core/copy";
import type { Publication } from "../../core/publication";
import { createPublicationScoring } from "../../core/publication-scores";
import { demoDataset } from "../../data/demo-dataset";
import { ReportsPage } from "./ReportsPage";
import { save } from "./download";

vi.mock("./download", () => ({ save: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("keeps saved filters available and explains the ranking caveat", () => {
  const query = { kind: "ranking", status: "inactive" };
  history.replaceState(
    null,
    "",
    `/scorecard/research?${new URLSearchParams({ query: JSON.stringify(query) })}`,
  );
  render(<ReportsPage dataset={demoDataset} />);
  expect(
    screen.getByRole("heading", { name: "Reporting accurately" }),
  ).toBeTruthy();
  expect(
    screen.getByText("One view of the evidence, not a verdict."),
  ).toBeTruthy();
  expect(
    (
      screen.getByRole("option", {
        name: "Former members",
      }) as HTMLOptionElement
    ).selected,
  ).toBe(true);
  expect(
    screen.queryByRole("button", { name: publicationExportCopy.label }),
  ).toBeNull();
});

it("cites the publication date in every report export, not the evidence cutoff", async () => {
  const dataset: Publication["dataset"] = {
    ...demoDataset,
    id: "reviewed",
    demo: false,
    asOf: "2026-11-01",
    reuseLicence: "CC-BY-4.0",
  };
  const publication: Publication = {
    dataset,
    scoring: await createPublicationScoring(dataset),
    id: "p1",
    previousId: null,
    createdAt: "2026-11-27T10:00:00Z",
    digest: "fixture",
    publishedBy: "fixture",
    summary: "Fixture",
  };
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  history.replaceState(null, "", "/scorecard/research");
  render(<ReportsPage dataset={dataset} publication={publication} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Download attributed CSV" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Download chart" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Copy spreadsheet table" }),
  );
  await screen.findByText("Attributed spreadsheet table copied.");
  const outputs = [
    ...vi.mocked(save).mock.calls.map(([, body]) => body),
    writeText.mock.calls[0][0],
  ];
  expect(outputs).toHaveLength(3);
  expect(
    outputs.map((body) => /Publication p1 \(([\d-]+)\)/.exec(body)?.[1]),
  ).toEqual(["2026-11-27", "2026-11-27", "2026-11-27"]);
});
