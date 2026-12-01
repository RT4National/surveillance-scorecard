import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFile, readdir } from "node:fs/promises";
import worker from "./index";
import * as auth from "./auth";
import { dataset, members, votes, records } from "../src/data/demo";
import { rubric } from "../src/core/scoring";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");
const permissive = ["staging", "local"];
const refused = [
  undefined,
  "",
  "production",
  "Production",
  "prod",
  "stagin",
  "STAGING",
  " staging",
  "staging ",
  "Local",
  "local\n",
  "development",
  "toString",
];
const refusal = "Production requires reviewed evidence without placeholders.";

describe("deployment tier safeguards", () => {
  let mf: Miniflare;
  let db: D1Database;
  const demo = {
    ...dataset,
    members,
    votes,
    records,
    rubric,
    sources: [],
    coverage: ["Fictional fixture"],
  };
  const placeholder = {
    ...demo,
    demo: false,
    votes: votes.map((vote) => ({
      ...vote,
      source: "https://clerk.house.gov/",
      rationale: "PLACEHOLDER-review this direction",
    })),
  };
  beforeAll(async () => {
    mf = new Miniflare(
      convertV4MiniflareOptions({
        name: "tier",
        modules: true,
        script: 'export default {fetch(){return new Response("ok")}}',
        d1Databases: ["DB"],
      }),
    );
    db = await mf.getD1Database("DB", "tier");
    const files = (await readdir(new URL("migrations/", root))).sort();
    const sql = (
      await Promise.all(files.map((file) => read(`migrations/${file}`)))
    ).join("\n");
    for (const statement of sql
      .split(/;\s*\n/)
      .reduce<string[]>((out, line) => {
        if (
          out.at(-1)?.startsWith("CREATE TRIGGER") &&
          !out.at(-1)!.trimEnd().endsWith("END")
        )
          out[out.length - 1] += ";\n" + line;
        else out.push(line);
        return out;
      }, []))
      if (statement.trim()) await db.prepare(statement).run();
  }, 30000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await mf?.dispose();
  });

  /** Sends a staff request to a Worker whose DEPLOYMENT_TIER is exactly `tier`. */
  const send = (
    tier: string | undefined,
    path: string,
    payload?: unknown,
    settings: Record<string, string> = {},
  ) =>
    worker.fetch(
      new Request(`https://scorecard.example/scorecard/api/staff/${path}`, {
        method: payload ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Staging-Staff": "ada",
        },
        body: payload ? JSON.stringify(payload) : undefined,
      }),
      {
        DB: db,
        ACCESS_ISSUER: "",
        ACCESS_AUDIENCE: "",
        STAFF_ROLES: "{}",
        ...(tier === undefined ? {} : { DEPLOYMENT_TIER: tier }),
        ...settings,
      } as unknown as Env,
    );
  async function signedIn<T>(run: (as: (name: string) => void) => Promise<T>) {
    const identity = vi.spyOn(auth, "authenticate");
    const as = (name: string) =>
      void identity.mockResolvedValue({
        email: `${name}@example.org`,
        role: "publisher",
      });
    as("author");
    try {
      return await run(as);
    } finally {
      identity.mockRestore();
    }
  }
  const draft = (data: unknown) => ({
    dataset: data,
    summary: "Tier fixture",
    basePublicationId: null,
  });

  it.each(refused)("refuses open staff mode for tier %j", async (tier) => {
    const open = { STAFF_OPEN_STAGING: "true" };
    expect((await send(tier, "session", undefined, open)).status).toBe(503);
  });

  it.each(permissive)("allows open staff mode for tier %j", async (tier) => {
    const open = { STAFF_OPEN_STAGING: "true" };
    const response = await send(tier, "session", undefined, open);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ open: true });
  });

  it.each(refused)(
    "refuses demo and placeholder data for tier %j",
    async (tier) => {
      await signedIn(async () => {
        for (const data of [demo, placeholder]) {
          const response = await send(tier, "drafts", draft(data));
          expect(response.status).toBe(422);
          expect(
            ((await response.json()) as { errors: string[] }).errors,
          ).toContain(refusal);
        }
      });
    },
  );

  it.each(permissive)(
    "accepts demo data and leaves placeholders to the other checks for tier %j",
    async (tier) => {
      await signedIn(async () => {
        expect((await send(tier, "drafts", draft(demo))).status).toBe(201);
        const response = await send(tier, "drafts", draft(placeholder));
        expect(JSON.stringify(await response.json())).not.toContain(refusal);
      });
    },
  );

  it.each(refused)(
    "refuses to review, publish or roll back to demo data for tier %j",
    async (tier) => {
      await signedIn(async (as) => {
        const latest = await db
          .prepare(
            "SELECT publication_id AS id, revision FROM current_publication WHERE singleton=1",
          )
          .first<{ id: string | null; revision: number }>();
        const created = await send("staging", "drafts", {
          ...draft(demo),
          basePublicationId: latest!.id,
        });
        expect(created.status).toBe(201);
        const { id } = (await created.json()) as { id: string };

        as("reviewer");
        const review = (value: string | undefined) =>
          send(value, `drafts/${id}/review`, { version: 1 });
        expect.soft((await review(tier)).status, "review").toBe(422);
        // If the refusal above failed, this repeat is a harmless conflict.
        await review("local");

        as("publisher");
        const publish = (value: string | undefined) =>
          send(value, `drafts/${id}/publish`, { version: 2 });
        expect.soft((await publish(tier)).status, "publish").toBe(422);
        await publish("staging");

        const current = await db
          .prepare(
            "SELECT publication_id AS id, revision FROM current_publication WHERE singleton=1",
          )
          .first<{ id: string; revision: number }>();
        expect(current!.revision).toBe(latest!.revision + 1);
        const rollback = (value: string | undefined, revision: number) =>
          send(value, "rollback", {
            publicationId: current!.id,
            revision,
            reason: "Tier rollback fixture",
          });
        expect((await rollback(tier, current!.revision)).status).toBe(422);
        for (const [index, value] of permissive.entries())
          expect(
            (await rollback(value, current!.revision + index)).status,
          ).toBe(200);
      });
    },
  );

  it("compares the tier only in the shared helper", async () => {
    const files = (await readdir(new URL("worker/", root))).filter(
      (file) => /\.ts$/.test(file) && !/\.(test|d)\.ts$/.test(file),
    );
    const users: string[] = [];
    for (const file of files)
      if ((await read(`worker/${file}`)).includes("DEPLOYMENT_TIER"))
        users.push(file);
    expect(users).toEqual(["tier.ts"]);
  });
});

describe("checked-in deployment tiers", () => {
  const expected = {
    default: "production",
    staging: "staging",
    production: "production",
  };

  it("sets every wrangler.jsonc environment", async () => {
    const config = JSON.parse(
      (await read("wrangler.jsonc")).replace(/,(\s*[}\]])/g, "$1"),
    ) as {
      vars: Record<string, string>;
      env: Record<string, { vars: Record<string, string> }>;
    };
    expect({
      default: config.vars.DEPLOYMENT_TIER,
      ...Object.fromEntries(
        Object.entries(config.env).map(([name, env]) => [
          name,
          env.vars.DEPLOYMENT_TIER,
        ]),
      ),
    }).toEqual(expected);
  });

  it("sets every cloudflare.config.ts environment", async () => {
    const blocks = (await read("cloudflare.config.ts"))
      .split(/^ {4}(?=case "|default:)/m)
      .slice(1);
    const tiers = Object.fromEntries(
      blocks.map((block) => [
        block.match(/^case "([^"]+)"/)?.[1] ?? "default",
        [...block.matchAll(/DEPLOYMENT_TIER: bindings\.text\("([^"]*)"\)/g)]
          .map((match) => match[1])
          .join(),
      ]),
    );
    expect(tiers).toEqual(expected);
  });

  it("gives the local tier only to the local preview command", async () => {
    const { scripts } = JSON.parse(await read("package.json")) as {
      scripts: Record<string, string>;
    };
    expect(scripts.preview).toBe(
      "wrangler dev --local --var DEPLOYMENT_TIER:local",
    );
    for (const [name, command] of Object.entries(scripts))
      if (name !== "preview")
        expect(command, name).not.toMatch(/--var\b|DEPLOYMENT_TIER/);
  });
});
