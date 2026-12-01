import { congressNumber } from "./congress";
import { congressTrendCopy, percentLabel } from "./copy";
import { attributionRows, exportAttribution } from "./dataExports";
import type { Publication } from "./publication";
import { toCsv } from "./research";
import { isPublishable } from "./publication";
import type { Party } from "./types";

export const minCongressItems = 5;
type AlignmentCount = { actions: number; aligned: number };
export interface CongressAlignment {
  congress: number;
  presidents: Party[];
  items: number;
  participants: number;
  entered: number | null;
  left: number | null;
  own: AlignmentCount;
  other: AlignmentCount;
  sparse: boolean;
}

/**
 * Roll calls only. Cosponsorship items record supporters and never opponents, so counting them
 * would move the share and pass the minimum without any votes. Member scores still include them.
 * Counts each vote once. The weighted "reform alignment" score comes only from scoring.ts.
 */
export function congressAlignment(
  publication: Publication,
): CongressAlignment[] {
  if (!isPublishable(publication)) return [];
  const byCongress = new Map<
    number,
    {
      presidents: Set<Party>;
      items: Set<string>;
      members: Set<string>;
      own: AlignmentCount;
      other: AlignmentCount;
    }
  >();
  const voteCongress = new Map<string, number>();
  for (const vote of publication.dataset.votes) {
    if (vote.kind === "cosponsorship") continue;
    const congress = congressNumber(vote.date);
    if (congress === null || vote.date > publication.dataset.asOf) continue;
    voteCongress.set(vote.id, congress);
    const group = byCongress.get(congress) ?? {
      presidents: new Set<Party>(),
      items: new Set<string>(),
      members: new Set<string>(),
      own: { actions: 0, aligned: 0 },
      other: { actions: 0, aligned: 0 },
    };
    group.presidents.add(vote.presidentParty);
    byCongress.set(congress, group);
  }
  for (const [memberId, score] of Object.entries(publication.scoring.scores)) {
    for (const entry of score.evidence) {
      if (!entry.scored) continue;
      const congress = voteCongress.get(entry.voteId);
      if (congress === undefined) continue;
      const group = byCongress.get(congress)!;
      group.items.add(entry.voteId);
      group.members.add(memberId);
      const context = entry.ownParty ? group.own : group.other;
      context.actions++;
      context.aligned += Number(entry.aligned);
    }
  }
  const difference = (left: Set<string>, right: Set<string>) =>
    [...left].filter((id) => !right.has(id)).length;

  return [...byCongress]
    .sort(([a], [b]) => a - b)
    .map(([congress, group]) => {
      const previous = byCongress.get(congress - 1);
      const comparable =
        group.members.size > 0 && previous && previous.members.size > 0;
      return {
        congress,
        presidents: [...group.presidents].sort(),
        items: group.items.size,
        participants: group.members.size,
        entered: comparable
          ? difference(group.members, previous.members)
          : null,
        left: comparable ? difference(previous.members, group.members) : null,
        own: group.own,
        other: group.other,
        sparse: group.items.size < minCongressItems,
      };
    });
}

export function alignmentShare(count: AlignmentCount) {
  return count.actions ? (100 * count.aligned) / count.actions : null;
}

export function congressAlignmentCsv(
  rows: CongressAlignment[],
  publication: Publication,
  origin: string,
) {
  return toCsv([
    [congressTrendCopy.title],
    ["Publication", publication.id, "Dataset", publication.dataset.id],
    ...attributionRows(
      exportAttribution(
        publication.dataset,
        publication.id,
        origin,
        undefined,
        publication.createdAt,
      ),
    ),
    ["Note", congressTrendCopy.basis],
    [
      "Publication",
      "Congress",
      "White House parties at roll calls",
      "Scored roll calls",
      "Members with scored roll-call votes",
      "New to roll-call sample",
      "Absent from roll-call sample",
      "Evidence status",
      "Own-party roll-call votes",
      "Own-party votes for reform",
      "Own-party share for reform",
      "Other-party roll-call votes",
      "Other-party votes for reform",
      "Other-party share for reform",
      "Overall share for reform",
    ],
    ...rows.map((row) => {
      const share = (count: AlignmentCount) => {
        const value = alignmentShare(count);
        return row.sparse || value === null ? "" : percentLabel(value);
      };
      return [
        publication.id,
        row.congress,
        row.presidents.join(" / "),
        row.items,
        row.participants,
        row.entered ?? "",
        row.left ?? "",
        row.sparse ? "Too few votes" : "Shown",
        row.own.actions,
        row.own.aligned,
        share(row.own),
        row.other.actions,
        row.other.aligned,
        share(row.other),
        share({
          actions: row.own.actions + row.other.actions,
          aligned: row.own.aligned + row.other.aligned,
        }),
      ];
    }),
  ]);
}
