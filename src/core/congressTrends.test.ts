import { expect, it } from "vitest";
import { demoDataset } from "../data/demo-dataset";
import { createPublicationScoring } from "./publication-scores";
import type { Publication } from "./publication";
import { congressAlignment, congressAlignmentCsv } from "./congressTrends";

const origin = "https://scorecard.example";

it("uses frozen scored actions, shows observed turnover, and exports the same figures", async () => {
  const [a, b, c] = demoDataset.members;
  const template = demoDataset.votes[0];
  const votes = [
    {
      ...template,
      id: "prev",
      date: "2025-01-02",
      presidentParty: "Democratic" as const,
    },
    {
      ...template,
      id: "next",
      date: "2025-01-03",
      presidentParty: "Republican" as const,
    },
  ];
  const dataset: Publication["dataset"] = {
    ...demoDataset,
    demo: false,
    id: "reviewed",
    votes,
    members: [a, b, c],
    records: [
      {
        memberId: a.id,
        voteId: "prev",
        outcome: template.reformVote,
        partyAtVote: "Democratic",
      },
      {
        memberId: b.id,
        voteId: "prev",
        outcome: template.reformVote,
        partyAtVote: "Republican",
      },
      {
        memberId: b.id,
        voteId: "next",
        outcome: template.reformVote,
        partyAtVote: "Republican",
      },
      {
        memberId: c.id,
        voteId: "next",
        outcome: template.reformVote === "Yes" ? "No" : "Yes",
        partyAtVote: "Democratic",
      },
      {
        memberId: a.id,
        voteId: "next",
        outcome: "Not voting",
        partyAtVote: "Republican",
      },
    ],
  };
  const p: Publication = {
    id: "published",
    dataset,
    scoring: await createPublicationScoring(dataset),
    createdAt: "2026-11-27",
    previousId: null,
    digest: "fixture",
    publishedBy: "fixture",
    summary: "Fixture",
  };
  const rows = congressAlignment(p);
  expect(rows.map((row) => row.congress)).toEqual([118, 119]);
  expect(rows[1]).toMatchObject({
    items: 1,
    presidents: ["Republican"],
    participants: 2,
    entered: 1,
    left: 1,
    sparse: true,
    own: { actions: 1, aligned: 1 },
    other: { actions: 1, aligned: 0 },
  });
  expect(congressAlignmentCsv(rows, p, origin)).toContain(
    '"published","119","Republican","1","2","1","1","Too few votes","1","1","","1","0","",""',
  );
  expect(
    congressAlignment({ ...p, dataset: { ...dataset, demo: true } }),
  ).toEqual([]);
});

async function reviewed(
  votes: Publication["dataset"]["votes"],
  records: Publication["dataset"]["records"],
  rubric = demoDataset.rubric,
): Promise<Publication> {
  const dataset: Publication["dataset"] = {
    ...demoDataset,
    demo: false,
    id: "reviewed",
    members: demoDataset.members.slice(0, 4),
    votes,
    records,
    rubric,
  };
  return {
    id: "published",
    dataset,
    scoring: await createPublicationScoring(dataset),
    createdAt: "2026-11-27",
    previousId: null,
    digest: "fixture",
    publishedBy: "fixture",
    summary: "Fixture",
  };
}
const item = (
  id: string,
  over: Partial<Publication["dataset"]["votes"][number]> = {},
) => ({
  ...demoDataset.votes[0],
  id,
  date: "2025-04-02",
  presidentParty: "Republican" as const,
  reformVote: "Yes" as const,
  weight: 1,
  ...over,
});
const record = (
  memberIndex: number,
  voteId: string,
  outcome: "Yes" | "No" = "Yes",
) => ({
  memberId: demoDataset.members[memberIndex].id,
  voteId,
  outcome,
  partyAtVote: "Republican" as const,
});

it("keeps cosponsorships out of the shares, minimum, participants and turnover", async () => {
  const rolls = [item("roll-1"), item("roll-2")];
  const rollRecords = rolls.flatMap((vote) => [
    record(0, vote.id),
    record(1, vote.id, "No"),
  ]);
  // Member 2 voted in the earlier Congress and returns only as a cosponsor.
  const earlier = item("earlier", { date: "2023-04-02" });
  const earlierRecords = [record(0, earlier.id), record(2, earlier.id)];
  const bills = ["b1", "b2", "b3"].map((id) =>
    item(id, { kind: "cosponsorship", presidentParty: "Democratic" }),
  );
  const billRecords = bills.flatMap((vote) =>
    [1, 2, 3].map((index) => record(index, vote.id)),
  );
  const withBills = await reviewed(
    [earlier, ...rolls, ...bills],
    [...earlierRecords, ...rollRecords, ...billRecords],
  );
  const rollsOnly = await reviewed(
    [earlier, ...rolls],
    [...earlierRecords, ...rollRecords],
  );
  expect(congressAlignment(withBills)[1]).toEqual({
    congress: 119,
    presidents: ["Republican"],
    items: 2,
    participants: 2,
    entered: 1,
    left: 1,
    own: { actions: 4, aligned: 2 },
    other: { actions: 0, aligned: 0 },
    sparse: true,
  });
  expect(congressAlignment(withBills)).toEqual(congressAlignment(rollsOnly));
  // Member grades still count them: two roll calls and three bills.
  expect(withBills.scoring!.scores[demoDataset.members[1].id].counted).toBe(5);
});

it("never passes the minimum or shows a share for a Congress with only cosponsorships", async () => {
  const bills = Array.from({ length: 5 }, (_, i) =>
    item(`bill-${i}`, { kind: "cosponsorship" }),
  );
  const records = bills.map((vote) => record(0, vote.id));
  const only = await reviewed(bills, records);
  expect(congressAlignment(only).filter((row) => !row.sparse)).toEqual([]);
  expect(
    congressAlignmentCsv(congressAlignment(only), only, origin),
  ).not.toContain("%");
  // The same five items pass as roll calls, so it is their kind that keeps them out.
  const rolls = bills.map((vote) => ({ ...vote, kind: "rollcall" as const }));
  expect(congressAlignment(await reviewed(rolls, records))[0]).toMatchObject({
    items: 5,
    sparse: false,
  });
});

it("labels the CSV columns as roll calls", async () => {
  const roll = item("roll-1");
  const p = await reviewed([roll], [record(0, roll.id)]);
  const csv = congressAlignmentCsv(congressAlignment(p), p, origin);
  expect(csv).toContain(
    '"Scored roll calls","Members with scored roll-call votes"',
  );
  expect(csv).not.toMatch(/actions|Scored items/);
});

it("counts votes equally and does not call the share alignment", async () => {
  const votes = [
    item("heavy", { weight: 2 }),
    ...["a", "b", "c", "d"].map((id) => item(id, { weight: 0.5 })),
  ];
  const p = await reviewed(
    votes,
    votes.map((vote) => record(0, vote.id, vote.id === "heavy" ? "No" : "Yes")),
  );
  // The weighted score is 50%; this share is 4 of 5 and must not borrow the score's name.
  expect(p.scoring!.scores[demoDataset.members[0].id].value).toBe(50);
  const csv = congressAlignmentCsv(congressAlignment(p), p, origin);
  expect(csv).toContain('"5","4","80%"');
  expect(csv).not.toMatch(/align/i);
  expect(csv).toContain("Share of votes cast for reform, by Congress");
  expect(csv).toContain("Each vote counts equally.");
});

it("keeps the scorer's split for Independents and says where they count", async () => {
  const votes = ["a", "b"].map((id) =>
    item(id, { presidentParty: "Democratic" }),
  );
  const p = await reviewed(
    votes,
    votes.map((vote) => ({
      ...record(0, vote.id),
      partyAtVote: "Independent" as const,
    })),
  );
  const rows = congressAlignment(p);
  expect(rows[0]).toMatchObject({
    own: { actions: 0, aligned: 0 },
    other: { actions: 2, aligned: 2 },
  });
  expect(congressAlignmentCsv(rows, p, origin)).toContain(
    "Independents count as other-party.",
  );
});
