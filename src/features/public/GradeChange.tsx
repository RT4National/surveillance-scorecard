import { useEffect, useState } from "react";
import { evidenceChanges, type Evidence } from "../../core/changelog";
import { publicationUrl } from "../../core/navigation";
import {
  checkIndex,
  checkSlice,
  sameBinding,
} from "../../core/publication-index";
import type { RecordEntry, Vote } from "../../core/types";

interface ChangeInput {
  memberId: string;
  grade?: string;
  publicationId?: string;
  previousId?: string | null;
  records?: readonly RecordEntry[];
  votes?: readonly Vote[];
}

/** Only votes in the member's previous records can revise their earlier evidence. */
function evidenceRevised(before: Evidence, after: Evidence) {
  const ids = new Set(before.records.map((record) => record.voteId));
  const earlier = ({ votes, records }: Evidence): Evidence => ({
    votes: votes.filter((vote) => ids.has(vote.id)),
    records,
  });
  return evidenceChanges(earlier(before), earlier(after)).revised;
}

export function usePublicationChange({
  memberId,
  grade,
  publicationId,
  previousId,
  records,
  votes,
}: ChangeInput) {
  const key = JSON.stringify([memberId, publicationId, previousId, grade]);
  const [resolved, setResolved] = useState<{
    key: string;
    type: "grade" | "evidence";
  }>();
  useEffect(() => {
    if (!grade || !publicationId || !previousId) return;
    const controller = new AbortController();
    const load = async () => {
      const prefix = `/scorecard/api/publications/${encodeURIComponent(previousId)}`;
      const response = await fetch(`${prefix}/index`, {
        signal: controller.signal,
      });
      if (!response.ok) return;
      const index = checkIndex(await response.json());
      if (
        index.publication.id !== previousId ||
        !index.scores ||
        index.dataset.demo ||
        /^placeholder-/i.test(previousId) ||
        /^placeholder-/i.test(index.dataset.id)
      )
        return;
      const before = Object.hasOwn(index.scores, memberId)
        ? index.scores[memberId]
        : undefined;
      if (before && before.grade !== grade) return "grade" as const;
      if (before && !records) return;

      // The index omits former members and the member's actual ballots.
      const evidence = await fetch(
        `${prefix}/members/${encodeURIComponent(memberId)}`,
        { signal: controller.signal },
      );
      if (!evidence.ok) return;
      const slice = checkSlice(await evidence.json());
      if (
        !sameBinding(slice.publication, index.publication) ||
        slice.member.id !== memberId ||
        !slice.score
      )
        return;
      if (slice.score.grade !== grade) return "grade" as const;
      if (
        records &&
        votes &&
        evidenceRevised(
          { votes: index.dataset.votes, records: slice.records },
          {
            votes,
            records: records.filter((record) => record.memberId === memberId),
          },
        )
      )
        return "evidence" as const;
    };
    void load()
      .then((type) => {
        if (!controller.signal.aborted)
          setResolved(type ? { key, type } : undefined);
      })
      .catch(() => {
        // Publication differences are optional when the previous snapshot is unavailable.
      });
    return () => controller.abort();
  }, [key, memberId, grade, publicationId, previousId, records, votes]);

  if (!previousId || resolved?.key !== key) return undefined;
  const archive = `/scorecard/archive?${new URLSearchParams({ m: memberId })}#publication-${encodeURIComponent(previousId)}`;
  return {
    type: resolved.type,
    href: publicationUrl(archive, publicationId),
    label:
      resolved.type === "grade"
        ? "Changed since the last publication"
        : "Evidence revised since the last publication",
  };
}
