import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(
  new URL("../../scripts/ingestion/store-roster.mjs", import.meta.url),
);
const path = "/scorecard/api/ingestion/roster";
const production = "https://restorethe4th.com";
const staging =
  "https://restore-the-fourth-scorecard-staging.zaki-0c1.workers.dev";
const token = "fixture-roster-token";
const asOf = "2025-01-10T00:00:00.000Z";
const page = '{"members":[]}';

// Runs in the script's process. It records where each request was meant to go, then sends the
// request, with the script's own options, to a local server.
const preload = `
import { appendFileSync } from "node:fs";
const send = globalThis.fetch;
globalThis.fetch = (url, options) => {
  appendFileSync(process.env.TEST_FETCH_LOG, String(url) + "\\n");
  return send(process.env.TEST_SERVER, options);
};
`;

describe("roster upload", () => {
  let dir: string;
  let log: string;
  let server: Server;
  let origin: string;
  let received: { url?: string; authorization?: string; body: string }[];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "scorecard-store-roster-"));
    log = join(dir, "fetch.log");
    await writeFile(join(dir, "preload.mjs"), preload);
    await writeFile(join(dir, "source-001.txt"), page);
    const source = {
      url: "https://api.congress.gov/v3/member",
      sha256: createHash("sha256").update(page).digest("hex"),
    };
    await writeFile(
      join(dir, "staging.json"),
      JSON.stringify({ run: { asOf, sources: [source] } }),
    );
    server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const { authorization } = request.headers;
      received.push({ url: request.url, authorization, body });
      if (request.url === "/redirect")
        response.writeHead(307, { Location: `${origin}/accept` }).end();
      else response.end(JSON.stringify({ capturedAt: asOf, stored: true }));
    });
    await new Promise<void>((done) =>
      server.listen(0, "127.0.0.1", () => done()),
    );
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(async () => {
    received = [];
    await writeFile(log, "");
  });

  async function run(endpoint: string, capture = dir, reply = "/accept") {
    const result = await new Promise<{ code: number; output: string }>((done) =>
      execFile(
        process.execPath,
        ["--import", join(dir, "preload.mjs"), script, capture],
        {
          env: {
            PATH: process.env.PATH,
            ROSTER_INGESTION_TOKEN: token,
            SCORECARD_ROSTER_URL: endpoint,
            TEST_FETCH_LOG: log,
            TEST_SERVER: `${origin}${reply}`,
          } as unknown as NodeJS.ProcessEnv,
        },
        (error, stdout, stderr) =>
          done({ code: error ? 1 : 0, output: stdout + stderr }),
      ),
    );
    expect(result.output).not.toContain(token);
    const sent = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    return { ...result, sent };
  }

  it.each([production, staging])("uploads the capture to %s", async (site) => {
    const result = await run(site + path);
    expect(result).toEqual({
      code: 0,
      output: "Stored the roster for staff review.\n",
      sent: [site + path],
    });
    expect(received).toEqual([
      {
        url: "/accept",
        authorization: `Bearer ${token}`,
        body: JSON.stringify({
          asOf,
          pages: [{ url: "https://api.congress.gov/v3/member", body: page }],
        }),
      },
    ]);
  });

  it.each([
    ["another host", `https://collector.example${path}`],
    ["lookalike suffix", `https://restorethe4th.com.evil.example${path}`],
    ["lookalike prefix", `https://evilrestorethe4th.com${path}`],
    ["lookalike letters", `https://restorethe4thсom.example${path}`],
    ["production subdomain", `https://www.restorethe4th.com${path}`],
    [
      "staging subdomain",
      `https://x.restore-the-fourth-scorecard-staging.zaki-0c1.workers.dev${path}`,
    ],
    [
      "another Worker on the account",
      `https://other.zaki-0c1.workers.dev${path}`,
    ],
    [
      "the same Worker name on another account",
      `https://restore-the-fourth-scorecard-staging.other.workers.dev${path}`,
    ],
    ["trailing dot", `https://restorethe4th.com.${path}`],
    ["staging trailing dot", `${staging}.${path}`],
    ["different port", `${production}:8443${path}`],
    ["http", `http://restorethe4th.com${path}`],
    ["userinfo", `https://user:hunter2@restorethe4th.com${path}`],
    ["username only", `https://hunter2@restorethe4th.com${path}`],
    [
      "allowed host as userinfo",
      `https://restorethe4th.com:hunter2@evil.example${path}`,
    ],
    ["wrong path", `${production}/scorecard/api/ingestion`],
    ["longer path", `${production}${path}/`],
    ["query", `${production}${path}?next=1`],
    ["fragment", `${production}${path}#part`],
    ["unset address", ""],
  ])("refuses %s before reading or sending anything", async (_, endpoint) => {
    const result = await run(endpoint);
    expect(result.sent).toEqual([]);
    expect(received).toEqual([]);
    expect(result.code).toBe(1);
    expect(result.output).not.toContain("hunter2");
    // A missing capture gives the same error, so the address is checked first.
    const missing = await run(endpoint, join(dir, "missing"));
    expect(missing).toEqual(result);
  });

  it("does not follow a redirect", async () => {
    const result = await run(production + path, dir, "/redirect");
    expect(result.code).toBe(1);
    expect(result.output).toContain("Roster storage returned HTTP 307.");
    expect(result.sent).toEqual([production + path]);
    expect(received.map((request) => request.url)).toEqual(["/redirect"]);
  });
});
