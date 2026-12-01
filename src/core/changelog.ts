import type { Dataset } from "./publication";
import type { RecordEntry, Rubric, Vote } from "./types";

export const changeReasonLabels = {
  initial: "First publication",
  "new-evidence": "New vote evidence",
  correction: "Existing evidence revised",
  rubric: "Grading rules changed",
  cutoff: "Evidence cutoff changed",
} as const;
export type ChangelogReason = keyof typeof changeReasonLabels;

export function isChangelogReason(value: unknown): value is ChangelogReason {
  return typeof value === "string" && Object.hasOwn(changeReasonLabels, value);
}

/** JSON with sorted property names, for comparison only: digests use the stored order. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : item,
  );
/** Every field counts except commonName, which pages only display and search. */
const voteEvidence = ({ commonName: _commonName, ...vote }: Vote) =>
  canonical(vote);

export interface Evidence {
  votes: readonly Vote[];
  records: readonly RecordEntry[];
}

/** Compares evidence for both the archive's reasons and the profile's notice. */
export function evidenceChanges(before: Evidence, after: Evidence) {
  const previousVotes = new Map(
    before.votes.map((vote) => [vote.id, voteEvidence(vote)]),
  );
  let added = false;
  let revised = false;
  for (const vote of after.votes) {
    const previous = previousVotes.get(vote.id);
    if (previous === undefined) added = true;
    else if (previous !== voteEvidence(vote)) revised = true;
    previousVotes.delete(vote.id);
  }
  revised ||= previousVotes.size > 0;
  const key = ({ memberId, voteId }: RecordEntry) =>
    JSON.stringify([memberId, voteId]);
  const previousRecords = new Map(
    before.records.map((record) => [key(record), record]),
  );
  for (const record of after.records) {
    const id = key(record);
    const previous = previousRecords.get(id);
    if (!previous) added = true;
    else if (
      previous.outcome !== record.outcome ||
      (record.outcome !== "Not eligible" &&
        previous.partyAtVote !== record.partyAtVote)
    )
      revised = true;
    previousRecords.delete(id);
  }
  revised ||= previousRecords.size > 0;
  return { added, revised };
}

export const rubricChanges = (before: Rubric, after: Rubric) =>
  canonical(before) !== canonical(after);

export function publicationReasons(
  before: Dataset | null,
  after: Dataset,
): ChangelogReason[] {
  if (!before) return ["initial"];
  const { added, revised } = evidenceChanges(before, after);
  const reasons: ChangelogReason[] = [];
  if (added) reasons.push("new-evidence");
  if (revised) reasons.push("correction");
  if (rubricChanges(before.rubric, after.rubric)) reasons.push("rubric");
  if (before.asOf !== after.asOf) reasons.push("cutoff");
  return reasons;
}
