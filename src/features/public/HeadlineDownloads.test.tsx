// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { publicationExport } from "../../core/dataExports";
import type { Publication } from "../../core/publication";
import { createPublicationScoring } from "../../core/publication-scores";
import type { Party } from "../../core/types";
import { demoDataset } from "../../data/demo-dataset";
import { save } from "./download";
import { HeadlineDownloads } from "./HeadlineDownloads";

vi.mock("./download", () => ({ save: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function licensed(
  absentParty: Party = "Republican",
): Promise<Publication> {
  const [serving, absent] = demoDataset.members;
  const vote = demoDataset.votes[0];
  const dataset: Publication["dataset"] = {
    ...demoDataset,
    id: "reviewed",
    demo: false,
    reuseLicence: "CC-BY-4.0",
    members: [serving, absent],
    votes: [vote],
    records: [
      {
        memberId: serving.id,
        voteId: vote.id,
        outcome: "Yes",
        partyAtVote: "Democratic",
      },
      {
        memberId: absent.id,
        voteId: vote.id,
        outcome: "Not eligible",
        partyAtVote: absentParty,
      },
    ],
  };
  return {
    id: "p1",
    dataset,
    scoring: await createPublicationScoring(dataset),
    previousId: null,
    createdAt: "2026-11-27T10:00:00Z",
    digest: "d".repeat(64),
    publishedBy: "fixture",
    summary: "Fixture",
  };
}

/** Every object anywhere in the value. */
function objects(value: unknown): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  const nested = Object.values(value).flatMap(objects);
  return Array.isArray(value)
    ? nested
    : [value as Record<string, unknown>, ...nested];
}
/** Copy of the value without the given keys, for comparing everything else. */
const without = (value: unknown, keys: string[]) =>
  JSON.parse(
    JSON.stringify(value, (key, v) => (keys.includes(key) ? undefined : v)),
  );

it("downloads a cleaned export, not the raw publication", async () => {
  const p = await licensed();
  const before = JSON.stringify(p);
  const { container } = render(<HeadlineDownloads publication={p} />);
  expect(
    [...container.querySelectorAll("a")]
      .map((a) => a.getAttribute("href"))
      .filter((href) => href?.startsWith("/scorecard/api/")),
  ).toEqual([]);

  fireEvent.click(
    screen.getByRole("button", { name: "Cleaned publication export (JSON)" }),
  );
  const [name, body] = vi.mocked(save).mock.calls[0];
  expect(name).toBe("scorecard-p1-export.json");
  expect(JSON.stringify(p)).toBe(before);

  const out = JSON.parse(body);
  const all = objects(out);
  const absent = all.filter((row) => row.outcome === "Not eligible");
  expect(absent).toHaveLength(2); // one record, one frozen evidence row
  for (const row of absent) {
    expect(row.partyAtVote).toBeNull();
    expect(Object.values(row).join()).not.toMatch(
      /Democrat|Republican|Independent/,
    );
  }
  const served = all.filter((row) => row.outcome === "Yes");
  expect(served.map((row) => row.partyAtVote)).toEqual([
    "Democratic",
    "Democratic",
  ]);
  expect(without(out.dataset, ["partyAtVote"])).toEqual(
    without(p.dataset, ["partyAtVote"]),
  );
  expect(without(out.scoring.scores, ["partyAtVote", "ownParty"])).toEqual(
    without(p.scoring!.scores, ["partyAtVote", "ownParty"]),
  );

  expect(out.export).toBe("Cleaned export, not the digest-verified original.");
  expect(all.filter((value) => "digest" in value)).toEqual([]);
  expect(out.originalDatasetDigest).toBe(p.digest);
  expect(out.originalScoringDigest).toBe(p.scoring!.digest);
  expect(out).toMatchObject({
    id: "p1",
    createdAt: p.createdAt,
    licence: "CC BY 4.0",
    citation: `Restore the Fourth, Surveillance Reform Scorecard, Publication p1 (2026-11-27), ${location.origin}/scorecard/research?publication=p1`,
  });
});

it.each(["Democratic", "Republican"] as const)(
  "does not reveal a Not eligible row's stored party (%s) through ownParty",
  async (absentParty) => {
    const p = await licensed(absentParty);
    const [serving, absent] = p.dataset.members;
    expect(p.dataset.votes[0].presidentParty).toBe("Democratic");
    expect(p.scoring!.scores[absent.id].evidence[0].ownParty).toBe(
      absentParty === "Democratic",
    );
    const before = JSON.stringify(p);

    const out = JSON.parse(
      JSON.stringify(publicationExport(p, location.origin)),
    );
    expect(out.scoring.scores[absent.id].evidence[0]).toMatchObject({
      outcome: "Not eligible",
      partyAtVote: null,
      ownParty: null,
    });
    expect(out.scoring.scores[serving.id]).toEqual(
      JSON.parse(JSON.stringify(p.scoring!.scores[serving.id])),
    );
    expect(
      out.dataset.records.filter((r: object) => "ownParty" in r),
    ).toEqual([]);
    expect(JSON.stringify(p)).toBe(before);
  },
);

it("offers no export without a confirmed licence", async () => {
  const p = await licensed();
  render(
    <HeadlineDownloads
      publication={{
        ...p,
        dataset: { ...p.dataset, reuseLicence: undefined },
      }}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
});
