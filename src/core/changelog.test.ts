import { describe, expect, it } from "vitest";
import { demoDataset } from "../data/demo-dataset";
import { publicationReasons } from "./changelog";
import type { Dataset, Publication } from "./publication";
import { publicationChanges } from "./reports";
import type { RecordEntry, Rubric, Vote } from "./types";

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

describe("archive comparison", () => {
  const record = demoDataset.records.find(
    ({ voteId, outcome }) => voteId === vote.id && outcome === "Yes",
  )!;
  const { memberId } = record;
  const others = demoDataset.records.filter((item) => item !== record);
  const publication = (dataset: Dataset): Publication => ({
    id: dataset.id,
    createdAt: dataset.asOf,
    publishedBy: "test",
    previousId: null,
    summary: "test",
    digest: "test",
    dataset,
  });
  const compare = (before: Dataset, after: Dataset) =>
    publicationChanges(publication(before), publication(after), memberId);
  const withRecord = (change: Partial<RecordEntry>): Dataset => ({
    ...demoDataset,
    records: [{ ...record, ...change }, ...others],
  });
  const withRubric = (change: Partial<Rubric>): Dataset => ({
    ...demoDataset,
    rubric: { ...demoDataset.rubric, ...change },
  });
  const withoutRecord = { ...demoDataset, records: others };
  const withoutVote = {
    ...demoDataset,
    votes: demoDataset.votes.slice(1),
    records: demoDataset.records.filter(({ voteId }) => voteId !== vote.id),
  };
  const withoutMember = {
    ...demoDataset,
    members: demoDataset.members.filter(({ id }) => id !== memberId),
    records: demoDataset.records.filter((item) => item.memberId !== memberId),
  };
  /** Adds differences that are not evidence. */
  const withNoise = (data: Dataset): Dataset =>
    reorder({
      ...data,
      votes: data.votes.map((item) => ({ ...item, commonName: "Other name" })),
    });

  it.each<[string, Dataset, Dataset]>([
    [
      "an added common name",
      demoDataset,
      withVote({ commonName: "Privacy Act" }),
    ],
    [
      "a changed common name",
      withVote({ commonName: "Privacy Act" }),
      withVote({ commonName: "Other name" }),
    ],
    [
      "a removed common name",
      withVote({ commonName: "Privacy Act" }),
      demoDataset,
    ],
    [
      "reordered vote properties",
      demoDataset,
      { ...demoDataset, votes: reorder(demoDataset.votes) },
    ],
    [
      "reordered record properties",
      demoDataset,
      { ...demoDataset, records: reorder(demoDataset.records) },
    ],
    [
      "reordered rubric properties",
      demoDataset,
      { ...demoDataset, rubric: reorder(demoDataset.rubric) },
    ],
    [
      "reordered grade band properties",
      withRubric({ gradeBands: [{ label: "Pass", minimum: 0 }] }),
      withRubric({ gradeBands: [{ minimum: 0, label: "Pass" }] }),
    ],
    [
      "the unused party of a member not eligible to vote",
      withRecord({ outcome: "Not eligible", partyAtVote: "Democratic" }),
      withRecord({ outcome: "Not eligible", partyAtVote: "Independent" }),
    ],
  ])("agrees that nothing changed for %s", (_name, before, after) => {
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
    expect(publicationReasons(before, after)).toEqual([]);
    expect(compare(before, after)).toMatchObject({
      reasons: [],
      changedVoteIds: [],
      rubricChanged: false,
      evidenceChanged: false,
      asOfChanged: false,
      gradeChanged: false,
      explanation: "No scoring evidence, rubric, or date cutoff change.",
    });
  });

  describe.each<[string, (data: Dataset) => Dataset]>([
    ["alone", (data) => data],
    ["with a common name and reordered properties", withNoise],
  ])("real changes %s", (_kind, update) => {
    it.each<[string, Dataset, Dataset]>([
      ...(
        [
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
        ] satisfies Partial<Vote>[]
      ).map((change): [string, Dataset, Dataset] => [
        `vote ${Object.keys(change)[0]}`,
        demoDataset,
        withVote(change),
      ]),
      ["outcome", demoDataset, withRecord({ outcome: "Not voting" })],
      [
        "party at the vote",
        demoDataset,
        withRecord({ partyAtVote: "Independent" }),
      ],
      ["record (added)", withoutRecord, demoDataset],
      ["record (removed)", demoDataset, withoutRecord],
      ["vote (added)", withoutVote, demoDataset],
      ["vote (removed)", demoDataset, withoutVote],
    ])("reports only the changed evidence for %s", (_name, before, after) => {
      const added =
        before.records.length < after.records.length ||
        before.votes.length < after.votes.length;
      expect(publicationReasons(before, update(after))).toEqual([
        added ? "new-evidence" : "correction",
      ]);
      expect(compare(before, update(after))).toMatchObject({
        reasons: ["evidence"],
        changedVoteIds: [vote.id],
        evidenceChanged: true,
        rubricChanged: false,
        asOfChanged: false,
      });
    });

    it.each<[string, Partial<Rubric>]>([
      ["version", { version: "other" }],
      ["minVotes", { minVotes: 99 }],
      ["minPerContext", { minPerContext: 99 }],
      ["consistencyThreshold", { consistencyThreshold: 99 }],
      ["gradeBands", { gradeBands: [{ label: "Pass", minimum: 0 }] }],
      ["lookbackYears", { lookbackYears: 99 }],
      ["halfLifeYears", { halfLifeYears: 99 }],
      ["minSharedTopics", { minSharedTopics: 99 }],
    ])("reports only the rubric for a changed %s", (_name, change) => {
      const after = update(withRubric(change));
      expect(publicationReasons(demoDataset, after)).toEqual(["rubric"]);
      expect(compare(demoDataset, after)).toMatchObject({
        reasons: ["rubric"],
        changedVoteIds: [],
        rubricChanged: true,
      });
    });

    it("reports only the cutoff for a changed cutoff", () => {
      const after = update({ ...demoDataset, asOf: "2099-01-01" });
      expect(publicationReasons(demoDataset, after)).toEqual(["cutoff"]);
      expect(compare(demoDataset, after)).toMatchObject({
        reasons: ["cutoff"],
        changedVoteIds: [],
        asOfChanged: true,
      });
    });

    it("reports a changed grade", () => {
      const pass = withRubric({
        minVotes: 1,
        minPerContext: 1,
        gradeBands: [{ label: "Pass", minimum: 0 }],
      });
      const other = update({
        ...pass,
        rubric: {
          ...pass.rubric,
          gradeBands: [{ label: "Other", minimum: 0 }],
        },
      });
      expect(compare(pass, other)).toMatchObject({
        before: { grade: "Pass" },
        after: { grade: "Other" },
        gradeChanged: true,
        reasons: ["rubric"],
      });
    });

    it("reports added and removed members with their evidence", () => {
      const changedVoteIds = demoDataset.records
        .filter((item) => item.memberId === memberId)
        .map(({ voteId }) => voteId)
        .sort();
      const shared = {
        reasons: ["evidence"],
        changedVoteIds,
        gradeChanged: true,
        explanation: expect.stringContaining(
          "The member is absent from one publication.",
        ),
      };
      expect(compare(withoutMember, update(demoDataset))).toMatchObject({
        ...shared,
        before: null,
        memberChanged: true,
      });
      expect(compare(demoDataset, update(withoutMember))).toMatchObject({
        ...shared,
        after: null,
        memberChanged: true,
      });
    });
  });
});
