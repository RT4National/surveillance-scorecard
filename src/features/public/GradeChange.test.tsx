// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildMemberSlice,
  buildPublicationIndex,
} from "../../core/publication-index";
import { createPublicationScoring } from "../../core/publication-scores";
import type { Publication } from "../../core/publication";
import type { RecordEntry, Vote } from "../../core/types";
import { demoDataset } from "../../data/demo-dataset";
import { usePublicationChange } from "./GradeChange";

function GradeChange(props: Parameters<typeof usePublicationChange>[0]) {
  const result = usePublicationChange(props);
  return result && <a href={result.href}>{result.label}</a>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("marks only a changed frozen grade and links to the archive comparison", async () => {
  const dataset = { ...demoDataset, demo: false, id: "test-records" };
  const member = dataset.members[0];
  const previous: Publication = {
    dataset,
    id: "before",
    digest: "a".repeat(64),
    createdAt: "2026-11-26",
    publishedBy: "fixture",
    summary: "First",
    previousId: null,
    scoring: await createPublicationScoring(dataset),
  };
  const index = buildPublicationIndex(previous);
  const fetchIndex = vi.fn(async () => Response.json(index));
  vi.stubGlobal("fetch", fetchIndex);

  const { rerender } = render(
    <GradeChange
      memberId={member.id}
      grade={index.scores![member.id].grade}
      publicationId="after"
      previousId="before"
    />,
  );
  await waitFor(() => expect(fetchIndex).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("link")).toBeNull();
  rerender(
    <GradeChange
      memberId={member.id}
      grade="Custom new grade"
      publicationId="after"
      previousId="before"
    />,
  );
  const link = await screen.findByRole("link", {
    name: "Changed since the last publication",
  });
  expect(link.getAttribute("href")).toBe(
    `/scorecard/archive?m=${member.id}&publication=after#publication-before`,
  );
});

it("links an evidence revision when the frozen grade is unchanged", async () => {
  const dataset = { ...demoDataset, demo: false, id: "test-records" };
  const member = dataset.members[0];
  const p: Publication = {
    dataset,
    id: "before",
    digest: "a".repeat(64),
    createdAt: "2026-11-26",
    publishedBy: "fixture",
    summary: "First",
    previousId: null,
    scoring: await createPublicationScoring(dataset),
  };
  const index = buildPublicationIndex(p);
  const slice = buildMemberSlice(p, member.id)!;
  const fetchPrevious = vi.fn(async (url: string) =>
    Response.json(url.endsWith("/index") ? index : slice),
  );
  vi.stubGlobal("fetch", fetchPrevious);
  const records = slice.records.map((record, index) =>
    index === 0 ? { ...record, outcome: "Not voting" as const } : record,
  );
  render(
    <GradeChange
      memberId={member.id}
      grade={slice.score!.grade}
      publicationId="after"
      previousId="before"
      records={records}
      votes={dataset.votes}
    />,
  );
  expect(
    await screen.findByRole("link", {
      name: "Evidence revised since the last publication",
    }),
  ).toBeTruthy();
  expect(fetchPrevious).toHaveBeenCalledTimes(2);
});

type Evidence = { records: RecordEntry[]; votes: Vote[] };
/**
 * The notice for the first member when their grade is unchanged. `change` edits their current
 * evidence, where the first vote is the one in their first record.
 */
async function noticeAfter(change: (evidence: Evidence) => Evidence) {
  const dataset = { ...demoDataset, demo: false, id: "test-records" };
  const p: Publication = {
    dataset,
    id: "before",
    digest: "a".repeat(64),
    createdAt: "2026-11-26",
    publishedBy: "fixture",
    summary: "First",
    previousId: null,
    scoring: await createPublicationScoring(dataset),
  };
  const index = buildPublicationIndex(p);
  const slice = buildMemberSlice(p, dataset.members[0].id)!;
  const responses: Response[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const response = Response.json(url.endsWith("/index") ? index : slice);
    responses.push(response);
    return response;
  });
  const scored = (vote: Vote) => vote.id === slice.records[0].voteId;
  const current = change({
    records: slice.records,
    votes: [
      ...dataset.votes.filter(scored),
      ...dataset.votes.filter((vote) => !scored(vote)),
    ],
  });
  render(
    <GradeChange
      memberId={slice.member.id}
      grade={slice.score!.grade}
      publicationId="after"
      previousId="before"
      {...current}
    />,
  );
  // The hook decides right after it reads the second response.
  await waitFor(() => {
    expect(responses).toHaveLength(2);
    expect(responses[1].bodyUsed).toBe(true);
  });
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
  return screen.queryByRole("link")?.textContent ?? null;
}

const reversed = <T extends object>(value: T) =>
  Object.fromEntries(Object.entries(value).reverse()) as T;
const changeVote =
  (change: (vote: Vote) => Partial<Vote>) =>
  ({ records, votes: [vote, ...votes] }: Evidence) => ({
    records,
    votes: [{ ...vote, ...change(vote) }, ...votes],
  });
const changeRecord =
  (change: Partial<RecordEntry>) =>
  ({ records: [record, ...records], votes }: Evidence) => ({
    records: [{ ...record, ...change }, ...records],
    votes,
  });

it.each<[string, (evidence: Evidence) => Evidence]>([
  ["a common name", changeVote(() => ({ commonName: "Privacy Act" }))],
  [
    "property order",
    ({ records, votes }) => ({
      records: records.map(reversed),
      votes: votes.map(reversed),
    }),
  ],
])("shows no notice for a change to %s", async (_name, change) => {
  expect(await noticeAfter(change)).toBeNull();
});

it.each<[string, (evidence: Evidence) => Evidence]>([
  ["bill", changeVote(() => ({ bill: "Other bill" }))],
  ["title", changeVote(() => ({ title: "Other title" }))],
  ["date", changeVote(() => ({ date: "2001-01-01" }))],
  ["administration", changeVote(() => ({ administration: "Other" }))],
  ["president's party", changeVote(() => ({ presidentParty: "Independent" }))],
  [
    "chamber",
    changeVote((vote) => ({
      chamber: vote.chamber === "House" ? "Senate" : "House",
    })),
  ],
  [
    "direction",
    changeVote((vote) => ({
      reformVote: vote.reformVote === "Yes" ? "No" : "Yes",
    })),
  ],
  ["weight", changeVote((vote) => ({ weight: vote.weight + 1 }))],
  ["topic", changeVote(() => ({ topic: "Other topic" }))],
  ["rationale", changeVote(() => ({ rationale: "Other rationale" }))],
  ["source", changeVote(() => ({ source: "https://www.congress.gov/other" }))],
  ["kind", changeVote(() => ({ kind: "cosponsorship" }))],
  ["outcome", changeRecord({ outcome: "Not voting" })],
  ["party at the vote", changeRecord({ partyAtVote: "Independent" })],
  [
    "record (removed)",
    ({ records, votes }) => ({ records: records.slice(1), votes }),
  ],
  [
    "vote (removed)",
    ({ records, votes }) => ({ records, votes: votes.slice(1) }),
  ],
])("reports revised evidence for a changed %s", async (_name, change) => {
  expect(await noticeAfter(change)).toBe(
    "Evidence revised since the last publication",
  );
});
