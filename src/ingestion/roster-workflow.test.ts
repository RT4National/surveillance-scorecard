import { beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";

const workflows = new URL("../../.github/workflows/", import.meta.url);
const artifact =
  "roster-staging-${{ github.run_id }}-${{ github.run_attempt }}";

/** Splits a workflow into its jobs. It relies on this repository's two-space YAML indentation. */
function jobsIn(text: string): Record<string, string> {
  const jobs = text.split(/^jobs:\n/m)[1] ?? "";
  return Object.fromEntries(
    jobs
      .split(/^ {2}(?=[\w-]+:$)/m)
      .filter((job) => job.trim())
      .map((job) => [job.slice(0, job.indexOf(":")), job]),
  );
}
const stepsIn = (job: string) => job.split(/^ {6}- /m).slice(1);
const lines = (text: string) => text.split("\n").map((line) => line.trim());

describe("checked-in roster workflow", () => {
  let text: string;
  let jobs: Record<string, string>;
  beforeAll(async () => {
    text = await readFile(new URL("ingestion.yml", workflows), "utf8");
    jobs = jobsIn(text);
  });

  it("reads the roster token only in the upload step of the protected job", async () => {
    const readers = Object.keys(jobs).filter((name) =>
      jobs[name].includes("secrets.ROSTER_INGESTION_TOKEN"),
    );
    expect(readers).toEqual(["store"]);
    expect(Object.keys(jobs)).toEqual(["stage", "store", "report"]);
    const steps = stepsIn(jobs.store);
    const upload = steps.filter((step) => step.includes("store-roster.mjs"));
    expect(upload).toHaveLength(1);
    expect(upload[0]).toContain(
      "ROSTER_INGESTION_TOKEN: ${{ secrets.ROSTER_INGESTION_TOKEN }}",
    );
    expect(text.match(/ROSTER_INGESTION_TOKEN/g)).toHaveLength(2);

    // Nothing else may name the token or read secrets as a group, as toJSON(secrets) does.
    const rest = [text.replace(upload[0], "")];
    for (const file of await readdir(workflows))
      if (file !== "ingestion.yml")
        rest.push(await readFile(new URL(file, workflows), "utf8"));
    for (const other of rest) {
      expect(other).not.toMatch(/ROSTER_INGESTION_TOKEN/i);
      for (const use of other.match(/\bsecrets\b[^\s}]*/gi) ?? [])
        expect(use).toBe("secrets.CONGRESS_API_KEY");
    }
  });

  it("requires a successful stage job, main, the switch and the environment", () => {
    const reader = Object.values(jobs).find((job) =>
      job.includes("secrets.ROSTER_INGESTION_TOKEN"),
    );
    const store = lines(reader!.split(/^ {4}steps:$/m)[0]);
    expect(store).toContain("environment: roster-ingestion");
    expect(store).toContain("needs: stage");
    expect(store.filter((line) => line.startsWith("if:"))).toEqual([
      "if: needs.stage.result == 'success' && needs.stage.outputs.enabled == 'true' && github.ref == 'refs/heads/main' && vars.SCORECARD_ROSTER_URL != ''",
    ]);
    // Only this job may name an environment: naming one that does not exist creates it.
    expect(text.match(/^\s*environment:/gm)).toHaveLength(1);
    // Runs start only on the schedule or by hand, never for a pull request.
    expect(text.match(/^on:\n((?: .*\n)+)/m)?.[1]).toBe(
      "  schedule:\n    - cron: '17 8 * * *'\n  workflow_dispatch:\n",
    );
  });

  it("gives the upload job read access and runs only the upload script", () => {
    expect(jobs.store).toContain(
      "    permissions:\n      contents: read\n    environment:",
    );
    expect(jobs.store).not.toMatch(/\b(npm|npx|tsx)\b|cache:/);
    expect(jobs.store.match(/uses: \S+/g)).toEqual([
      "uses: actions/checkout@v4",
      "uses: actions/setup-node@v4",
      "uses: actions/download-artifact@v4",
    ]);
    expect(jobs.store).toContain("persist-credentials: false");
    expect(jobs.store.match(/\bnode .*/g)).toEqual([
      'node scripts/ingestion/store-roster.mjs "$RUNNER_TEMP/scorecard-roster")"',
    ]);
  });

  it("uploads the capture from the stage job's artifact, even when only the upload is rerun", () => {
    // A rerun of the store job has a new attempt number, so it takes the name from the stage job.
    expect(lines(jobs.stage)).toContain(`artifact: ${artifact}`);
    expect(lines(jobs.stage)).toContain(`name: ${artifact}`);
    expect(jobs.stage).toContain("uses: actions/upload-artifact@v4");
    expect(lines(jobs.store)).toContain(
      "name: ${{ needs.stage.outputs.artifact }}",
    );
  });

  it("skips every fetch and upload when the Congress key is missing", () => {
    expect(jobs.stage).toContain(
      "enabled: ${{ steps.configuration.outputs.enabled }}",
    );
    const [configuration, ...rest] = stepsIn(jobs.stage);
    expect(configuration).toContain("id: configuration");
    for (const step of rest)
      expect(step).toContain("steps.configuration.outputs.enabled == 'true'");
  });

  it.each([
    ["success", "false", "skipped", /^$/],
    ["success", "true", "success", /staff storage step succeeded/],
    ["success", "true", "skipped", /Staff storage was skipped/],
    ["success", "true", "failure", /staff storage did not succeed \(failure\)/],
    [
      "success",
      "true",
      "cancelled",
      /staff storage did not succeed \(cancelled\)/,
    ],
    [
      "failure",
      "true",
      "skipped",
      /Roster staging did not succeed \(failure\)/,
    ],
    [
      "cancelled",
      "",
      "skipped",
      /Roster staging did not succeed \(cancelled\)/,
    ],
  ])(
    "reports stage %s (enabled %j) with store %s",
    (stage, enabled, store, expected) => {
      expect(lines(jobs.report)).toContain("needs: [stage, store]");
      expect(lines(jobs.report)).toContain("if: always()");
      expect(lines(jobs.report)).toContain("permissions: {}");
      const script = jobs.report
        .split(/^ {8}run: \|\n/m)[1]
        .replace(/^ {10}/gm, "");
      const dir = mkdtempSync(join(tmpdir(), "scorecard-roster-report-"));
      const summary = join(dir, "summary.md");
      try {
        execFileSync(
          "bash",
          ["-e", "-c", `: > "$GITHUB_STEP_SUMMARY"\n${script}`],
          {
            env: {
              PATH: process.env.PATH,
              GITHUB_STEP_SUMMARY: summary,
              STAGE_RESULT: stage,
              STAGE_ENABLED: enabled,
              STORE_RESULT: store,
            } as unknown as NodeJS.ProcessEnv,
          },
        );
        expect(readFileSync(summary, "utf8").trim()).toMatch(expected);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
