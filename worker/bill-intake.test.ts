import { afterEach, expect, it, vi } from "vitest";
import type { Dataset } from "../src/core/publication";
import type { Vote } from "../src/core/types";
import { demoDataset } from "../src/data/demo-dataset";
import { addReviewedRollcall } from "../src/features/editor/rollcallDraft";
import { stageBillSupport } from "./bill-intake";
import { validateDataset } from "./validation";

afterEach(() => {
  vi.useRealTimers();
});

const sponsor = { bioguideId: "A000001", party: "D", fullName: "Sponsor" };
const cosponsor = {
  bioguideId: "B000002",
  party: "R",
  fullName: "Cosponsor",
  sponsorshipDate: "2025-01-06",
};
const withdrawn = {
  ...cosponsor,
  bioguideId: "C000003",
  sponsorshipWithdrawnDate: "2025-02-01",
};
const pages = (count = 1) => [
  {
    bill: {
      congress: 119,
      type: "HR",
      number: 2,
      originChamber: "House",
      introducedDate: "2025-01-03",
      title: "Example bill",
      sponsors: [sponsor],
      cosponsors: { count, countIncludingWithdrawnCosponsors: 2 },
    },
  },
  {
    cosponsors: [cosponsor, withdrawn],
    pagination: { count: 1, countIncludingWithdrawnCosponsors: 2 },
  },
];

it("stages supporters and source captures with a header-only credential", async () => {
  const bodies = pages();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json(bodies.shift()));
  const stage = await stageBillSupport(
    { congress: 119, bill: "H.R. 2", asOf: "2025-06-01" },
    "fixture-key",
    fetcher,
  );
  expect(stage.records.map((record) => record.memberId)).toEqual([
    "A000001",
    "B000002",
  ]);
  expect(stage.kind).toBe("cosponsorship");
  expect(stage.sources).toHaveLength(2);
  expect(JSON.stringify(stage)).not.toContain("fixture-key");
  for (const [url, options] of fetcher.mock.calls) {
    expect(String(url)).not.toContain("fixture-key");
    expect(new Headers(options?.headers).get("X-Api-Key")).toBe("fixture-key");
    expect(options?.redirect).toBe("manual");
  }
});

it("rejects a mismatch between the bill total and the cosponsor listing", async () => {
  const bodies = pages(2);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json(bodies.shift()));
  await expect(
    stageBillSupport(
      { congress: 119, bill: "HR2", asOf: "2025-06-01" },
      "fixture-key",
      fetcher,
    ),
  ).rejects.toMatchObject({ status: 502 });
});

const billPage = "https://www.congress.gov/bill/119th-congress/house-bill/2";
const billApi = "https://api.congress.gov/v3/bill/119/hr/2?format=json";
const listApi =
  "https://api.congress.gov/v3/bill/119/hr/2/cosponsors?format=json&limit=250&offset=0";
const rollcallSource = "https://clerk.house.gov/evs/2025/roll002.xml";
const liveBase: Dataset = {
  ...demoDataset,
  id: "reviewed-v1",
  demo: false,
  members: ["A000001", "B000002"].map((id) => ({
    ...demoDataset.members[0],
    id,
    chamber: "House",
  })),
  votes: [
    {
      ...demoDataset.votes[0],
      id: "house-119-1-2",
      chamber: "House",
      source: rollcallSource,
    },
  ],
  records: [
    {
      memberId: "A000001",
      voteId: "house-119-1-2",
      outcome: "Yes",
      partyAtVote: "Democratic",
    },
  ],
  sources: [
    {
      url: rollcallSource,
      sha256: "a".repeat(64),
      kind: "votes",
      retrievedAt: "2025-01-04T00:00:00Z",
    },
  ],
};
const editorial = {
  title: "Reviewed title",
  administration: "Example",
  presidentParty: "Republican" as const,
  reformVote: "Yes" as const,
  topic: "Privacy",
  rationale: "Reviewed explanation",
  weight: 1,
};
const unmatched = (id = "cosponsor-119-hr-2") =>
  `Live vote lacks a matching captured source: ${id}`;
async function importBill() {
  const bodies = pages();
  const stage = await stageBillSupport(
    { congress: 119, bill: "H.R. 2", asOf: liveBase.asOf },
    "fixture-key",
    async () => Response.json(bodies.shift()),
  );
  return addReviewedRollcall(liveBase, stage, editorial);
}

it("accepts imported bill support in a live draft and keeps the public bill page", async () => {
  expect(validateDataset(liveBase)).toEqual([]);
  const draft = await importBill();
  expect(draft.votes.at(-1)?.source).toBe(billPage);
  expect(draft.sources.map(({ url }) => url)).toEqual([
    rollcallSource,
    billApi,
    listApi,
  ]);
  expect(validateDataset(draft)).toEqual([]);
});

it("rejects live bill support unless its ID, page and captures name one bill", async () => {
  const draft = await importBill();
  const withItem = (patch: Partial<Vote>): Dataset => ({
    ...draft,
    votes: [draft.votes[0], { ...draft.votes[1], ...patch }],
    records: draft.records.map((record) =>
      record.voteId === draft.votes[1].id
        ? { ...record, voteId: patch.id ?? record.voteId }
        : record,
    ),
  });
  const withUrls = (change: (url: string) => string): Dataset => ({
    ...draft,
    sources: draft.sources.map((s) => ({ ...s, url: change(s.url) })),
  });

  for (const id of [
    "cosponsor-119-hr-3",
    "cosponsor-118-hr-2",
    "cosponsor-119-s-2",
    "cosponsor-119-hr-02",
    "cosponsor-119-hr-2-extra",
    "manual-item",
  ])
    expect(validateDataset(withItem({ id })), id).toContain(unmatched(id));
  for (const source of [
    "https://www.congress.gov/bill/119th-congress/house-bill/3",
    "https://www.congress.gov/bill/118th-congress/house-bill/2",
    `${billPage}0`,
    `${billPage}/text`,
    billApi,
  ])
    expect(validateDataset(withItem({ source })), source).toContain(
      unmatched(),
    );
  for (const [from, to] of [
    ["/hr/2?", "/hr/3?"],
    ["/hr/2/", "/hr/3/"],
    ["/hr/2", "/hr/20"],
    ["/bill/119/", "/bill/118/"],
    ["offset=0", "offset=250"],
    ["//api.congress.gov", "//api.congress.gov.example.com"],
    ["//api.congress.gov", "//xapi.congress.gov"],
    ["//api.congress.gov", "//api.congress.gov:8443"],
    ["//api.", "//example.com/https://api."],
  ])
    expect(
      validateDataset(withUrls((url) => url.replace(from, to))),
      `${from} -> ${to}`,
    ).toContain(unmatched());
});

it("rejects a bill type that Congress.gov does not use", async () => {
  const draft = await importBill();
  const id = "cosponsor-119-constructor-2";
  expect(
    validateDataset({
      ...draft,
      votes: [
        draft.votes[0],
        {
          ...draft.votes[1],
          id,
          source: "https://www.congress.gov/bill/119th-congress/undefined/2",
        },
      ],
      records: [
        draft.records[0],
        ...draft.records.slice(1).map((r) => ({ ...r, voteId: id })),
      ],
      sources: draft.sources.map((s) => ({
        ...s,
        url: s.url.replace("/hr/", "/constructor/"),
      })),
    }),
  ).toContain(unmatched(id));
});

it("requires both bill-support captures and keeps the roll-call rule", async () => {
  const draft = await importBill();
  for (const required of [billApi, listApi]) {
    expect(
      validateDataset({
        ...draft,
        sources: draft.sources.filter(({ url }) => url !== required),
      }),
      required,
    ).toContain(unmatched());
    expect(
      validateDataset({
        ...draft,
        sources: draft.sources.map((s) =>
          s.url === required ? { ...s, kind: "members" as const } : s,
        ),
      }),
      required,
    ).toContain(unmatched());
  }
  for (const kind of [undefined, "rollcall" as const])
    expect(
      validateDataset({
        ...draft,
        votes: [draft.votes[0], { ...draft.votes[1], kind }],
      }),
    ).toContain(unmatched());
  expect(
    validateDataset({
      ...draft,
      votes: [{ ...draft.votes[0], source: billPage }, draft.votes[1]],
    }),
  ).toContain(unmatched("house-119-1-2"));
});

it("requires a list capture for every page the recorded cosponsors fill", async () => {
  const draft = await importBill();
  const supporters = Array.from({ length: 252 }, (_, i) => ({
    ...draft.records[1],
    memberId: `Z${String(i).padStart(6, "0")}`,
  }));
  const large: Dataset = {
    ...draft,
    members: [
      ...draft.members,
      ...supporters.map(({ memberId }) => ({
        ...draft.members[0],
        id: memberId,
      })),
    ],
    records: [draft.records[0], ...supporters],
  };
  expect(validateDataset(large)).toContain(unmatched());
  const next = {
    ...draft.sources[2],
    url: listApi.replace("offset=0", "offset=250"),
  };
  expect(
    validateDataset({ ...large, sources: [...large.sources, next] }),
  ).toEqual([]);
});

async function stageThrough(asOf: unknown) {
  const bodies = pages();
  return stageBillSupport(
    { congress: 119, bill: "H.R. 2", asOf },
    "fixture-key",
    async () => Response.json(bodies.shift()),
  );
}

it("counts sign-ons on the cutoff date and leaves out later ones", async () => {
  const before = await stageThrough("2025-01-05");
  expect(before.records.map(({ memberId }) => memberId)).toEqual(["A000001"]);
  expect(before.supporters).toHaveLength(1);
  expect(before.leftOut).toBe(1);

  const onCutoff = await stageThrough("2025-01-06");
  expect(onCutoff.records.map(({ memberId }) => memberId)).toEqual([
    "A000001",
    "B000002",
  ]);
  expect(onCutoff).toMatchObject({
    cutoff: "2025-01-06",
    leftOut: 0,
    supporters: [
      { memberId: "A000001", role: "sponsor", date: "2025-01-03" },
      { memberId: "B000002", role: "cosponsor", date: "2025-01-06" },
    ],
  });

  // The sponsor counts from introduction. Withdrawn support never counts.
  const beforeIntroduction = await stageThrough("2025-01-02");
  expect(beforeIntroduction.records).toEqual([]);
  expect(beforeIntroduction.leftOut).toBe(2);
});

it.each([undefined, null, "", "2025-02-30", "2025-6-1", "June 1, 2025", 20250601])(
  "rejects the evidence cutoff %j before any request",
  async (asOf) => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      stageBillSupport(
        { congress: 119, bill: "H.R. 2", asOf },
        "fixture-key",
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

it("notes that support withdrawn since a past cutoff is unknown", async () => {
  vi.useFakeTimers({ now: new Date("2025-03-01T12:00:00Z"), toFake: ["Date"] });
  const note = "Support withdrawn since 2025-02-28 cannot be reconstructed.";
  expect((await stageThrough("2025-02-28")).warnings).toContain(note);
  for (const current of ["2025-03-01", "2025-03-02"])
    expect((await stageThrough(current)).warnings.join()).not.toContain(
      "reconstructed",
    );
});
