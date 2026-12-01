// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  congressAlignment,
  congressAlignmentCsv,
} from "../../core/congressTrends";
import type { Publication } from "../../core/publication";
import { createPublicationScoring } from "../../core/publication-scores";
import { demoDataset } from "../../data/demo-dataset";
import { CongressTrends } from "./CongressTrends";

it("renders chart shares and exports exactly the chart's Congress rows", async () => {
  const member = demoDataset.members[0];
  const votes = Array.from({ length: 5 }, (_, i) => ({
    ...demoDataset.votes[0],
    id: `roll-${i}`,
    date: "2025-04-02",
    presidentParty: "Republican" as const,
  }));
  const dataset: Publication["dataset"] = {
    ...demoDataset,
    id: "reviewed",
    demo: false,
    reuseLicence: "CC-BY-4.0",
    members: [member],
    votes,
    records: votes.map((vote) => ({
      memberId: member.id,
      voteId: vote.id,
      outcome: vote.reformVote,
      partyAtVote: "Republican",
    })),
  };
  const p: Publication = {
    dataset,
    scoring: await createPublicationScoring(dataset),
    id: "archive",
    previousId: null,
    createdAt: "2026-11-27",
    digest: "fixture",
    publishedBy: "fixture",
    summary: "Fixture",
  };
  const download = vi.fn();
  const { rerender } = render(
    <CongressTrends publication={p} download={download} />,
  );
  expect(
    screen.getByRole("heading", {
      name: "Share of votes cast for reform, by Congress",
    }),
  ).toBeTruthy();
  expect(screen.getByText(/Each vote counts equally\./)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/align/i);
  expect(screen.getByText(/Independents count as other-party\./)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "119th Congress" })).toBeTruthy();
  expect(screen.getByText(/Roll-call votes only\./)).toBeTruthy();
  expect(
    screen.getByText(/White House at roll calls · 5 scored roll calls/),
  ).toBeTruthy();
  expect(
    screen.getByText(/^1 member with scored roll-call votes$/),
  ).toBeTruthy();
  expect(screen.getAllByText(/100% for reform · 5 of 5/)).toHaveLength(2);
  fireEvent.click(
    screen.getByRole("button", { name: "Download Congress vote share CSV" }),
  );
  expect(download).toHaveBeenCalledWith(
    "congress-vote-share-archive.csv",
    expect.stringContaining('"Licence","CC BY 4.0"'),
    "text/csv;charset=utf-8",
  );
  expect(download).toHaveBeenCalledWith(
    "congress-vote-share-archive.csv",
    congressAlignmentCsv(congressAlignment(p), p, location.origin),
    "text/csv;charset=utf-8",
  );
  expect(download.mock.calls[0][1]).toContain(
    `Publication archive (2026-11-27), ${location.origin}/scorecard/research?publication=archive`,
  );
  // Without a confirmed licence the chart stays and the download goes.
  rerender(
    <CongressTrends
      publication={{ ...p, dataset: { ...dataset, reuseLicence: undefined } }}
      download={download}
    />,
  );
  expect(screen.getByRole("heading", { name: "119th Congress" })).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <CongressTrends
      publication={{ ...p, dataset: { ...dataset, demo: true } }}
      download={download}
    />,
  );
  expect(screen.queryByRole("heading", { name: /by Congress$/ })).toBeNull();
});
