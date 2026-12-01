import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile } from "node:fs/promises";
import worker from "./index";
import * as auth from "./auth";
import { validateDataset } from "./validation";
import { dataset, members, votes, records } from "../src/data/demo";
import { rubric } from "../src/core/scoring";
const fixture = {
  ...dataset,
  members,
  votes,
  records,
  rubric,
  sources: [],
  coverage: ["Fictional fixture"],
};
describe("Access identity verification", () => {
  const config = {
    ACCESS_ISSUER: "https://example.cloudflareaccess.com",
    ACCESS_AUDIENCE: "audience",
    STAFF_ROLES: '{"editor@example.org":"editor"}',
  };
  it("refuses absent and malformed identities, even on localhost", async () => {
    await expect(
      auth.authenticate(new Request("http://localhost/"), config),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      auth.authenticate(
        new Request("https://example.org/", {
          headers: { "Cf-Access-Jwt-Assertion": "invalid" },
        }),
        config,
      ),
    ).rejects.toMatchObject({ status: 401 });
  });
  it("verifies signatures, issuer, audience, expiry and configured role", async () => {
    const pair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    );
    const key = {
      ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
      kid: "test",
    };
    const fetcher = vi.fn(async () =>
      Response.json({ keys: [key] }),
    ) as typeof fetch;
    const enc = (v: unknown) =>
      Buffer.from(JSON.stringify(v)).toString("base64url");
    const token = async (patch: Record<string, unknown> = {}) => {
      const data = `${enc({ alg: "RS256", kid: "test" })}.${enc({ iss: config.ACCESS_ISSUER, aud: ["audience"], email: "editor@example.org", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 100, ...patch })}`;
      const sig = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        pair.privateKey,
        new TextEncoder().encode(data),
      );
      return `${data}.${Buffer.from(sig).toString("base64url")}`;
    };
    const request = (jwt: string) =>
      new Request("https://example.org/", {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      });
    expect(
      await auth.authenticate(request(await token()), config, fetcher),
    ).toEqual({ email: "editor@example.org", role: "editor" });
    for (const patch of [
      { iss: "https://other.cloudflareaccess.com" },
      { aud: ["wrong"] },
      { exp: 1 },
      { email: "outsider@example.org" },
    ])
      await expect(
        auth.authenticate(request(await token(patch)), config, fetcher),
      ).rejects.toBeInstanceOf(auth.HttpError);
    const good = await token();
    await expect(
      auth.authenticate(
        request(good.slice(0, -8) + "AAAAAAAA"),
        config,
        fetcher,
      ),
    ).rejects.toMatchObject({ status: 401 });
  });
});
describe("D1 editorial workflow", () => {
  let mf: Miniflare;
  let env: Env;
  beforeAll(async () => {
    mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "test",
        modules: true,
        script: 'export default {fetch(){return new Response("ok")}}',
        d1Databases: ["DB"],
      }),
    );
    const db = await mf.getD1Database("DB", "test");
    const sql = (
      await Promise.all(
        [
          "0001_editorial.sql",
          "0002_draft_base.sql",
          "0003_staged_roster.sql",
          "0004_publication_changelog.sql",
        ].map((file) =>
          readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8"),
        ),
      )
    ).join("\n");
    for (const statement of sql
      .split(/;\s*\n/)
      .reduce<string[]>((out, line) => {
        if (
          out.length &&
          out.at(-1)!.startsWith("CREATE TRIGGER") &&
          !out.at(-1)!.trimEnd().endsWith("END")
        )
          out[out.length - 1] += ";\n" + line;
        else out.push(line);
        return out;
      }, [])) {
      if (statement.trim()) await db.prepare(statement).run();
    }
    env = {
      DB: db,
      ACCESS_ISSUER: "",
      ACCESS_AUDIENCE: "",
      STAFF_ROLES: "{}",
      DEPLOYMENT_TIER: "local",
    } as Env;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await mf?.dispose();
  });
  const send = async (path: string, method = "GET", data?: unknown) =>
    worker.fetch(
      new Request(`https://scorecard.example/scorecard/api${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: data ? JSON.stringify(data) : undefined,
      }),
      env,
    );
  it("blocks unauthenticated mutation before touching data", async () => {
    expect(
      (
        await send("/staff/drafts", "POST", {
          dataset: fixture,
          summary: "test",
        })
      ).status,
    ).toBe(401);
  });
  it("rejects demo and placeholder drafts in production and refuses open staff mode", async () => {
    const read = (path: string, payload?: unknown, open?: string) =>
      worker.fetch(
        new Request(`https://scorecard.example/scorecard/api/staff/${path}`, {
          method: payload ? "POST" : "GET",
          headers: { "Content-Type": "application/json" },
          body: payload ? JSON.stringify(payload) : undefined,
        }),
        {
          ...env,
          DEPLOYMENT_TIER: "production",
          STAFF_OPEN_STAGING: open,
        } as Env,
      );
    expect((await read("session", undefined, "true")).status).toBe(503);
    const identity = vi
      .spyOn(auth, "authenticate")
      .mockResolvedValue({ email: "editor@example.org", role: "editor" });
    try {
      const payload = {
        dataset: fixture,
        summary: "Test",
        basePublicationId: null,
      };
      const demo = await read("drafts", payload);
      expect(JSON.stringify(await demo.json())).toContain(
        "Production requires reviewed evidence without placeholders.",
      );
      const placeholder = await read("drafts", {
        ...payload,
        dataset: {
          ...fixture,
          demo: false,
          votes: fixture.votes.map((vote) => ({
            ...vote,
            source: "https://clerk.house.gov/",
            rationale: "PLACEHOLDER-review this direction",
          })),
        },
      });
      expect(placeholder.status).toBe(422);
      expect(JSON.stringify(await placeholder.json())).toContain(
        "Production requires reviewed evidence without placeholders.",
      );
    } finally {
      identity.mockRestore();
    }
  });
  it("stores complete roster captures for review without creating drafts or publications", async () => {
    const capture = {
      asOf: "2025-01-10T00:00:00.000Z",
      pages: [
        {
          url: "https://api.congress.gov/v3/member?currentMember=true&format=json&limit=250&offset=0",
          body: JSON.stringify({
            pagination: { count: 1 },
            members: [
              {
                bioguideId: "A000001",
                name: "Approved fixture",
                state: "California",
                partyName: "Democratic",
                terms: { item: [{ chamber: "Senate", startYear: 2025 }] },
              },
            ],
          }),
        },
      ],
    };
    const sendCapture = (data: typeof capture, credential: string) =>
      worker.fetch(
        new Request(
          "https://scorecard.example/scorecard/api/ingestion/roster",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${credential}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(data),
          },
        ),
        { ...env, ROSTER_INGESTION_TOKEN: "fixture-roster-token" } as Env,
      );
    expect((await sendCapture(capture, "wrong-credential")).status).toBe(401);
    expect(
      (await sendCapture({ ...capture, pages: [] }, "fixture-roster-token"))
        .status,
    ).toBe(422);
    const first = await sendCapture(capture, "fixture-roster-token");
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      stored: true,
      capturedAt: capture.asOf,
    });
    const older = await sendCapture(
      { ...capture, asOf: "2025-01-09T00:00:00.000Z" },
      "fixture-roster-token",
    );
    expect(await older.json()).toMatchObject({ stored: false });
    expect((await send("/staff/stage/roster")).status).toBe(401);
    const identity = vi
      .spyOn(auth, "authenticate")
      .mockResolvedValue({ email: "editor@example.org", role: "editor" });
    try {
      const result = await send("/staff/stage/roster");
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        asOf: capture.asOf,
        members: [{ id: "A000001" }],
        sources: [
          {
            url: capture.pages[0].url,
            sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
          },
        ],
      });
    } finally {
      identity.mockRestore();
    }
    const raw = await env.DB.prepare(
      "SELECT capture FROM staged_roster_capture WHERE singleton=1",
    ).first<{ capture: string }>();
    expect(JSON.parse(raw!.capture)).toEqual(capture);
    const counts = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM drafts) AS drafts, (SELECT count(*) FROM publications) AS publications",
    ).first();
    expect(counts).toEqual({ drafts: 0, publications: 0 });
  });
  it("rejects invalid datasets and live promotion of demo records", () => {
    expect(validateDataset(fixture)).toEqual([]);
    expect(validateDataset({ ...fixture, members: [null] })).not.toEqual([]);
    expect(validateDataset({ ...fixture, demo: false })).not.toEqual([]);
    expect(validateDataset({ ...fixture, asOf: "2000-01-01" })).not.toEqual([]);
  });
  it("accepts only official House and Senate contact links", () => {
    const errors = (contactUrl: unknown) =>
      validateDataset({
        ...fixture,
        members: [{ ...members[0], contactUrl }, ...fixture.members.slice(1)],
      });
    for (const url of [
      "https://house.gov/representatives",
      "https://example.house.gov/contact",
      "https://www.example.senate.gov/contact/email-me",
      "https://senate.gov:443/",
      "https://EXAMPLE.Senate.gov/contact",
    ])
      expect(errors(url), url).toEqual([]);
    for (const url of [
      "https://house.gov.example.com/contact",
      "https://senate.gov.example.com/contact",
      "https://nothouse.gov/contact",
      "https://example.nothouse.gov/contact",
      "https://example-senate.gov/contact",
      "https://example.com/house.gov",
      "https://example.com?x=.house.gov",
      "https://example.com#.house.gov",
      "https://example.com\\@house.gov",
      "https://house.gov@example.com/contact",
      "https://user@example.house.gov/contact",
      "https://user:secret@example.house.gov/contact",
      "https://example.house.gov:8443/contact",
      "https://.house.gov/contact",
      "https://house.gov./contact",
      "https://www.congress.gov/member/example",
      "http://example.house.gov/contact",
      "//example.house.gov/contact",
      "javascript:alert(1)//.house.gov",
      "",
      null,
    ])
      expect(errors(url), String(url)).toContain(
        `Invalid member ${members[0].id}`,
      );
  });
  it("accepts one-sided bill-support items and rejects malformed kinds or outcomes", () => {
    const item = {
      ...votes[0],
      id: "cosponsor-117-s-1265",
      kind: "cosponsorship" as const,
      chamber: members[0].chamber,
    };
    const supported = {
      ...fixture,
      votes: [...fixture.votes, item],
      records: [
        ...fixture.records,
        {
          memberId: members[0].id,
          voteId: item.id,
          outcome: "Yes" as const,
          partyAtVote: members[0].party,
        },
      ],
    };
    expect(validateDataset(supported)).toEqual([]);
    expect(
      validateDataset({
        ...supported,
        votes: [...fixture.votes, { ...item, kind: "petition" }],
      }),
    ).toContain(
      "Invalid vote or missing rationale/source: cosponsor-117-s-1265",
    );
    expect(
      validateDataset({
        ...supported,
        records: [
          ...fixture.records,
          { ...supported.records.at(-1)!, outcome: "No" as const },
        ],
      }),
    ).toContain(
      `Bill support records only sponsors and cosponsors: ${members[0].id}/cosponsor-117-s-1265`,
    );
    expect(
      validateDataset({
        ...fixture,
        votes: fixture.votes.map((v) => ({ ...v, kind: "rollcall" as const })),
      }),
    ).toEqual([]);
  });
  it("requires matching official captures for every live vote and accepts local reviewed portraits", () => {
    const source = "https://clerk.house.gov/evs/2026/roll003.xml";
    const live = {
      ...fixture,
      id: "reviewed-v1",
      demo: false,
      members: [
        {
          ...members[0],
          id: "A000001",
          chamber: "House" as const,
          portrait: {
            url: "/scorecard/portraits/A000001.jpg",
            attribution: "US Congress",
            rights: "public-domain" as const,
            rightsSource: "https://www.congress.gov/member/A000001",
            reviewedBy: "editor@example.org",
          },
        },
      ],
      votes: [
        { ...votes[0], id: "house-2026-3", chamber: "House" as const, source },
      ],
      records: [
        {
          memberId: "A000001",
          voteId: "house-2026-3",
          outcome: "Yes" as const,
          partyAtVote: "Democratic" as const,
        },
      ],
      sources: [
        {
          url: source,
          retrievedAt: "2026-09-07T00:00:00Z",
          sha256: "a".repeat(64),
          kind: "votes" as const,
        },
      ],
    };
    expect(validateDataset(live)).toEqual([]);
    expect(
      validateDataset({
        ...live,
        sources: [{ ...live.sources[0], kind: "members" }],
      }),
    ).toContain("Live vote lacks a matching captured source: house-2026-3");
    expect(
      validateDataset({
        ...live,
        votes: [
          {
            ...live.votes[0],
            source: "https://clerk.house.gov.attacker.example/roll.xml",
          },
        ],
      }),
    ).toContain(
      "Live vote needs an official congressional source: house-2026-3",
    );
    expect(
      validateDataset({
        ...live,
        members: [
          {
            ...live.members[0],
            portrait: {
              ...live.members[0].portrait,
              url: "/scorecard/portraits/../secret.jpg",
            },
          },
        ],
      }),
    ).not.toEqual([]);
  });
  it("accepts sourced historical service but rejects contradictory exact-day party histories", () => {
    const m = members[0];
    const v = {
      ...votes[0],
      chamber: m.chamber === "House" ? ("Senate" as const) : ("House" as const),
    };
    const historical = {
      ...fixture,
      members: [m],
      votes: [v],
      records: [
        {
          memberId: m.id,
          voteId: v.id,
          outcome: "Yes" as const,
          partyAtVote: "Democratic" as const,
        },
      ],
      affiliations: [
        {
          memberId: m.id,
          kind: "term" as const,
          name: v.chamber,
          start: "2000-01-01",
          precision: "day" as const,
          source: "https://www.congress.gov/",
        },
      ],
    };
    expect(validateDataset(historical)).toEqual([]);
    expect(
      validateDataset({
        ...historical,
        affiliations: [
          { ...historical.affiliations[0], start: "2000", precision: "year" },
        ],
      }),
    ).not.toEqual([]);
    expect(
      validateDataset({
        ...historical,
        affiliations: [
          ...historical.affiliations,
          {
            memberId: m.id,
            kind: "party",
            name: "Republican",
            start: "2000-01-01",
            precision: "day",
            source: "https://www.congress.gov/",
          },
        ],
      }),
    ).toContain(
      `Recorded party contradicts exact-day affiliation: ${m.id}/${v.id}`,
    );
  });
  it("keeps open staging drafts demo-only", async () => {
    const identity = vi.spyOn(auth, "authenticate").mockResolvedValue({
      email: "ada@staging.invalid",
      role: "publisher",
      open: true,
    });
    const response = await send("/staff/drafts", "POST", {
      dataset: { ...fixture, demo: false },
      summary: "Open staging attempt",
      basePublicationId: null,
    });
    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain(
      "Open staging access can only save demo datasets",
    );
    identity.mockRestore();
  });
  it("requires independent review, rejects stale edits, publishes immutable snapshots and audits rollback", async () => {
    const identity = vi
      .spyOn(auth, "authenticate")
      .mockResolvedValue({ email: "author@example.org", role: "editor" });
    const created = await send("/staff/drafts", "POST", {
      dataset: fixture,
      summary: "Initial fixture",
      basePublicationId: null,
    });
    expect(created.status).toBe(201);
    const d = (await created.json()) as { id: string };
    expect(
      (
        await send(`/staff/drafts/${d.id}`, "PUT", {
          version: 0,
          dataset: fixture,
          summary: "stale",
        })
      ).status,
    ).toBe(409);
    identity.mockResolvedValue({
      email: "author@example.org",
      role: "publisher",
    });
    expect(
      (await send(`/staff/drafts/${d.id}/review`, "POST", { version: 1 }))
        .status,
    ).toBe(403);
    identity.mockResolvedValue({
      email: "reviewer@example.org",
      role: "reviewer",
    });
    expect(
      (await send(`/staff/drafts/${d.id}/review`, "POST", { version: 1 }))
        .status,
    ).toBe(200);
    identity.mockResolvedValue({
      email: "publisher@example.org",
      role: "publisher",
    });
    const published = await send(`/staff/drafts/${d.id}/publish`, "POST", {
      version: 2,
    });
    expect(published.status).toBe(201);
    const p = (await published.json()) as { id: string; digest: string };
    expect(p.digest).toMatch(/^[a-f0-9]{64}$/);
    const productionRollback = await worker.fetch(
      new Request("https://scorecard.example/scorecard/api/staff/rollback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          publicationId: p.id,
          revision: 1,
          reason: "Production rollback fixture",
        }),
      }),
      { ...env, DEPLOYMENT_TIER: "production" },
    );
    expect(productionRollback.status).toBe(422);
    const changelog = await send("/publications");
    expect(changelog.status).toBe(200);
    expect(await changelog.json()).toMatchObject({
      publications: [{ id: p.id, changeReasons: ["initial"] }],
    });
    expect(
      (await send(`/staff/drafts/${d.id}/publish`, "POST", { version: 2 }))
        .status,
    ).toBe(409);
    await expect(
      env.DB.prepare("UPDATE publications SET snapshot=? WHERE id=?")
        .bind("{}", p.id)
        .run(),
    ).rejects.toThrow("immutable");
    await expect(
      env.DB.prepare("DELETE FROM publications WHERE id=?").bind(p.id).run(),
    ).rejects.toThrow("immutable");
    expect(
      (
        await send("/staff/rollback", "POST", {
          publicationId: p.id,
          revision: 0,
          reason: "Rollback explanation",
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await send("/staff/rollback", "POST", {
          publicationId: p.id,
          revision: 1,
          reason: "Rollback explanation",
        })
      ).status,
    ).toBe(200);
    const audit = await env.DB.prepare("SELECT * FROM audit").all();
    expect(audit.results.length).toBeGreaterThanOrEqual(4);
    const c = {
      publicationId: p.id,
      memberId: fixture.members[0].id,
      message: "Please inspect this member evidence.",
    };
    expect((await send("/corrections", "POST", c)).status).toBe(403);
    identity.mockRestore();
  });
  it("rejects publishing and editing across an intervening publication until explicit rebase and new review", async () => {
    const base = (await (await send("/publications/latest")).json()) as {
      id: string;
    };
    const identity = vi
      .spyOn(auth, "authenticate")
      .mockResolvedValue({ email: "author@example.org", role: "editor" });
    const a = (await (
      await send("/staff/drafts", "POST", {
        dataset: fixture,
        summary: "Branch A",
        basePublicationId: base.id,
      })
    ).json()) as { id: string };
    const b = (await (
      await send("/staff/drafts", "POST", {
        dataset: fixture,
        summary: "Branch B",
        basePublicationId: base.id,
      })
    ).json()) as { id: string };
    identity.mockResolvedValue({
      email: "reviewer@example.org",
      role: "reviewer",
    });
    for (const d of [a, b])
      expect(
        (await send(`/staff/drafts/${d.id}/review`, "POST", { version: 1 }))
          .status,
      ).toBe(200);
    identity.mockResolvedValue({
      email: "publisher@example.org",
      role: "publisher",
    });
    const published = await send(`/staff/drafts/${a.id}/publish`, "POST", {
      version: 2,
    });
    expect(published.status).toBe(201);
    const current = (await published.json()) as { id: string };
    expect(
      (await send(`/staff/drafts/${b.id}/publish`, "POST", { version: 2 }))
        .status,
    ).toBe(409);
    expect(
      (
        await send(`/staff/drafts/${b.id}`, "PUT", {
          version: 2,
          dataset: fixture,
          summary: "stale write",
          basePublicationId: base.id,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await send("/staff/drafts", "POST", {
          dataset: fixture,
          summary: "stale create",
          basePublicationId: base.id,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await send(`/staff/drafts/${b.id}/rebase`, "POST", {
          version: 2,
          basePublicationId: current.id,
        })
      ).status,
    ).toBe(200);
    expect(
      (await send(`/staff/drafts/${b.id}/publish`, "POST", { version: 3 }))
        .status,
    ).toBe(409);
    const rebased = await env.DB.prepare(
      "SELECT dataset,status,reviewer,base_publication_id FROM drafts WHERE id=?",
    )
      .bind(b.id)
      .first<{
        dataset: string;
        status: string;
        reviewer: string | null;
        base_publication_id: string;
      }>();
    expect(rebased?.dataset).toBe(JSON.stringify(fixture));
    expect(rebased?.reviewer).toBeNull();
    expect(rebased?.base_publication_id).toBe(current.id);
    const pointer = await env.DB.prepare(
      "SELECT revision FROM current_publication WHERE singleton=1",
    ).first<{ revision: number }>();
    const rollback = await send("/staff/rollback", "POST", {
      publicationId: base.id,
      revision: pointer!.revision,
      reason: "Verify the archive follows the live pointer",
    });
    expect(rollback.status).toBe(200);
    const archive = await send("/publications");
    expect(await archive.json()).toMatchObject({
      currentId: base.id,
      publications: [
        { id: current.id, sequence: 2 },
        { id: base.id, sequence: 1 },
      ],
    });
    identity.mockRestore();
  });
  it("bounds UTF8 uploads and publishes compressible snapshots beyond the old raw-row limit", async () => {
    const base = (await (await send("/publications/latest")).json()) as {
      id: string;
    };
    const identity = vi
      .spyOn(auth, "authenticate")
      .mockResolvedValue({ email: "author@example.org", role: "editor" });
    // Multibyte text proves the guard counts UTF8 bytes, not JavaScript string length.
    const large = {
      ...fixture,
      votes: fixture.votes.map((v, i) =>
        i === 0 ? { ...v, rationale: "界".repeat(4_000_000) } : v,
      ),
    };
    const payload = {
      dataset: large,
      summary: "Capacity test",
      basePublicationId: base.id,
    };
    expect((await send("/staff/drafts", "POST", payload)).status).toBe(413);
    large.votes[0].rationale = "";
    const overhead = new TextEncoder().encode(
      JSON.stringify(payload),
    ).byteLength;
    large.votes[0].rationale = "界".repeat(
      Math.floor((1_799_000 - overhead) / 3),
    );
    const created = await send("/staff/drafts", "POST", payload);
    expect(created.status).toBe(201);
    const d = (await created.json()) as { id: string };
    identity.mockResolvedValue({
      email: "reviewer@example.org",
      role: "reviewer",
    });
    expect(
      (await send(`/staff/drafts/${d.id}/review`, "POST", { version: 1 }))
        .status,
    ).toBe(200);
    identity.mockResolvedValue({
      email: "publisher@example.org",
      role: "publisher",
    });
    const response = await send(`/staff/drafts/${d.id}/publish`, "POST", {
      version: 2,
    });
    expect(response.status).toBe(201);
    const published = (await response.json()) as { id: string };
    expect(
      ((await (await send("/publications/latest")).json()) as { id: string })
        .id,
    ).toBe(published.id);
    identity.mockRestore();
  }, 30000);

  const clerk = "https://clerk.house.gov/evs/2026/roll003.xml";
  const reviewed = {
    ...fixture,
    id: "reviewed-v1",
    demo: false,
    members: [{ ...members[0], id: "A000001", chamber: "House" as const }],
    votes: [
      {
        ...votes[0],
        id: "house-2026-3",
        chamber: "House" as const,
        source: clerk,
      },
    ],
    records: [
      {
        memberId: "A000001",
        voteId: "house-2026-3",
        outcome: "Yes" as const,
        partyAtVote: "Democratic" as const,
      },
    ],
    sources: [
      {
        url: clerk,
        retrievedAt: "2026-09-07T00:00:00Z",
        sha256: "a".repeat(64),
        kind: "votes" as const,
      },
    ],
    coverage: ["Reviewed fixture"],
  };
  /**
   * Asks production to take every editorial step with this dataset and summary, and returns its
   * statuses. When production refuses a step, the same step runs outside production, so the
   * next one is still tested.
   */
  async function productionSteps(
    dataset: typeof reviewed,
    summary: string,
    // An empty object leaves the tier unset.
    tier: { DEPLOYMENT_TIER?: string } = { DEPLOYMENT_TIER: "production" },
  ) {
    const identity = vi.spyOn(auth, "authenticate");
    const actAs = (name: string) =>
      identity.mockResolvedValue({
        email: `${name}@example.org`,
        role: "publisher",
      });
    const request = async (
      target: Env,
      path: string,
      data: unknown,
      method = "POST",
    ) => {
      const response = await worker.fetch(
        new Request(`https://scorecard.example/scorecard/api/staff/${path}`, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }),
        target,
      );
      return {
        status: response.status,
        id: ((await response.json()) as { id?: string }).id,
      };
    };
    const { DEPLOYMENT_TIER: _, ...bindings } = env;
    const production = { ...bindings, ...tier } as Env;
    try {
      const base = await env.DB.prepare(
        "SELECT publication_id FROM current_publication",
      ).first<{ publication_id: string | null }>();
      const payload = {
        dataset,
        summary,
        basePublicationId: base!.publication_id,
      };
      actAs("author");
      const create = await request(production, "drafts", payload);
      const draft = await request(env, "drafts", payload);
      expect(draft.status).toBe(201);
      const path = `drafts/${draft.id}`;
      const step = async (action: string, data = {}, method = "POST") => {
        const send = async (target: Env) => {
          const row = await env.DB.prepare(
            "SELECT version FROM drafts WHERE id=?",
          )
            .bind(draft.id!)
            .first<{ version: number }>();
          return request(
            target,
            `${path}${action}`,
            { ...data, version: row!.version },
            method,
          );
        };
        const result = await send(production);
        const done = result.status < 400 ? result : await send(env);
        expect(done.status).toBeLessThan(300);
        return { status: result.status, id: done.id };
      };
      const save = await step("", payload, "PUT");
      actAs("reviewer");
      const review = await step("/review");
      const publish = await step("/publish");
      const pointer = await env.DB.prepare(
        "SELECT revision FROM current_publication",
      ).first<{ revision: number }>();
      const rollback = await request(production, "rollback", {
        publicationId: publish.id,
        revision: pointer!.revision,
        reason: "Production rollback fixture",
      });
      return {
        create: create.status,
        save: save.status,
        review: review.status,
        publish: publish.status,
        rollback: rollback.status,
      };
    } finally {
      identity.mockRestore();
    }
  }
  const accepted = {
    create: 201,
    save: 200,
    review: 200,
    publish: 201,
    rollback: 200,
  };
  const refused = {
    create: 422,
    save: 422,
    review: 422,
    publish: 422,
    rollback: 422,
  };

  it("accepts reviewed evidence at every production step", async () => {
    expect(await productionSteps(reviewed, "Reviewed evidence")).toEqual(
      accepted,
    );
  });
  it.each([
    ["at the start", "PLACEHOLDER-direction"],
    ["after a newline", "Reviewed.\nPLACEHOLDER-direction"],
    ["after a tab", "Reviewed.\tplaceholder-direction"],
    ["after an underscore", "s_Placeholder-direction"],
    ["after a letter", "xPLACEHOLDER-direction"],
    ["in capitals", "Bill support (PLACEHOLDER): unreviewed direction"],
  ])(
    "refuses a dataset placeholder %s at every production step",
    async (_position, rationale) => {
      expect(
        await productionSteps(
          { ...reviewed, votes: [{ ...reviewed.votes[0], rationale }] },
          "Reviewed evidence",
        ),
      ).toEqual(refused);
    },
  );
  it("refuses a placeholder in a dataset key at every production step", async () => {
    const dataset = { ...reviewed, "note\nPLACEHOLDER-key": "Reviewed" };
    expect(await productionSteps(dataset, "Reviewed evidence")).toEqual(
      refused,
    );
  });
  it.each([
    "PLACEHOLDER-validation-only",
    "First line\nplaceholder-summary",
    "PLACEHOLDER staging dry run 2026-11-30: real data, unreviewed directions",
    "s_PLACEHOLDER summary",
  ])(
    "refuses the public summary %j at every production step",
    async (summary) => {
      // productionSteps also shows that each step still succeeds outside production.
      expect(await productionSteps(reviewed, summary)).toEqual(refused);
    },
  );
  it.each([
    {},
    { DEPLOYMENT_TIER: "" },
    { DEPLOYMENT_TIER: "Production" },
    { DEPLOYMENT_TIER: "stagin" },
    { DEPLOYMENT_TIER: "STAGING" },
    { DEPLOYMENT_TIER: "staging " },
    { DEPLOYMENT_TIER: "Local" },
  ])("refuses placeholder summaries at every step for %j", async (tier) => {
    expect(
      await productionSteps(reviewed, "PLACEHOLDER-validation-only", tier),
    ).toEqual(refused);
  });
  it.each(["staging", "local"])(
    "accepts placeholder summaries at every step for tier %j",
    async (DEPLOYMENT_TIER) => {
      expect(
        await productionSteps(reviewed, "PLACEHOLDER-validation-only", {
          DEPLOYMENT_TIER,
        }),
      ).toEqual(accepted);
    },
  );
  it("accepts ordinary lower-case mentions of placeholders in a summary", async () => {
    expect(
      await productionSteps(
        reviewed,
        "Replaced placeholders with reviewed data",
      ),
    ).toEqual(accepted);
  });
});
