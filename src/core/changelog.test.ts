import { expect, it } from "vitest";
import { demoDataset } from "../data/demo-dataset";
import { publicationReasons } from "./changelog";
import type { Dataset } from "./publication";
import type { RecordEntry, Vote } from "./types";

it("separates added evidence from revisions, rubric and cutoff changes", () => {
  const before = demoDataset;
  const added = { ...before.votes[0], id: "new-vote" };
  const [record, ...rest] = before.records;
  const after = {
    ...before,
    votes: [...before.votes, added],
    records: [{ ...record, outcome: "Not voting" as const }, ...rest],
    rubric: { ...before.rubric, minVotes: before.rubric.minVotes + 1 },
    asOf: "2026-11-27",
  };
  expect(publicationReasons(before, after)).toEqual([
    "new-evidence",
    "correction",
    "rubric",
    "cutoff",
  ]);
  expect(publicationReasons(null, before)).toEqual(["initial"]);
  expect(
    publicationReasons(before, {
      ...before,
      records: [...before.records].reverse(),
    }),
  ).toEqual([]);
});

/** The same JSON value with every object's properties in reverse order. */
const reorder = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).reverse())
      : item,
  );

const vote = demoDataset.votes[0];
const withVote = (change: Partial<Vote>): Dataset => ({
  ...demoDataset,
  votes: [{ ...vote, ...change }, ...demoDataset.votes.slice(1)],
});

it("ignores an added, changed or removed common name", () => {
  const named = withVote({ commonName: "Privacy Act" });
  expect(publicationReasons(demoDataset, named)).toEqual([]);
  expect(
    publicationReasons(named, withVote({ commonName: "Other name" })),
  ).toEqual([]);
  expect(publicationReasons(named, demoDataset)).toEqual([]);
});

it("ignores property order in votes, records and rubric, but not grade bands", () => {
  const withPassMark = (minimum: number): Dataset => ({
    ...demoDataset,
    rubric: {
      ...demoDataset.rubric,
      gradeBands: [
        { label: "Pass", minimum },
        { label: "Fail", minimum: 0 },
      ],
    },
  });
  const before = withPassMark(50);
  const reordered = reorder(before);
  expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(before));
  expect(publicationReasons(before, reordered)).toEqual([]);
  expect(publicationReasons(before, reorder(withPassMark(60)))).toEqual([
    "rubric",
  ]);
});

it.each<Partial<Vote>>([
  { bill: "Other bill" },
  { title: "Other title" },
  { date: "2001-01-01" },
  { administration: "Other administration" },
  { presidentParty: "Independent" },
  { chamber: vote.chamber === "House" ? "Senate" : "House" },
  { reformVote: vote.reformVote === "Yes" ? "No" : "Yes" },
  { weight: vote.weight + 1 },
  { topic: "Other topic" },
  { rationale: "Other rationale" },
  { source: "https://www.congress.gov/other" },
  { kind: "cosponsorship" },
])("reports a vote changed by %j", (change) => {
  expect(
    publicationReasons(
      demoDataset,
      reorder(withVote({ ...change, commonName: "Privacy Act" })),
    ),
  ).toEqual(["correction"]);
});

it("reports added, removed and changed evidence", () => {
  const [record, ...records] = demoDataset.records;
  const removed = { ...demoDataset, records };
  expect(publicationReasons(demoDataset, removed)).toEqual(["correction"]);
  expect(publicationReasons(removed, demoDataset)).toEqual(["new-evidence"]);
  const retired = { ...demoDataset, votes: demoDataset.votes.slice(1) };
  expect(publicationReasons(demoDataset, retired)).toEqual(["correction"]);
  expect(publicationReasons(retired, demoDataset)).toEqual(["new-evidence"]);
  const changed = (change: Partial<RecordEntry>) =>
    publicationReasons(demoDataset, {
      ...demoDataset,
      records: [{ ...record, ...change }, ...records],
    });
  expect(changed({})).toEqual([]);
  expect(changed({ outcome: "Not voting" })).toEqual(["correction"]);
  expect(changed({ partyAtVote: "Independent" })).toEqual(["correction"]);
});
