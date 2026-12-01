import { useMemo } from "react";
import { congressLabel } from "../../core/congress";
import {
  alignmentShare,
  congressAlignment,
  congressAlignmentCsv,
  minCongressItems,
} from "../../core/congressTrends";
import { congressTrendCopy, percentLabel } from "../../core/copy";
import { canDownloadPublication } from "../../core/dataExports";
import type { Publication } from "../../core/publication";

export function CongressTrends({
  publication,
  download,
}: {
  publication?: Publication;
  download: (file: string, body: string, type: string) => void;
}) {
  const rows = useMemo(
    () => (publication ? congressAlignment(publication) : []),
    [publication],
  );
  if (!publication || !rows.length) return null;
  return (
    <section
      className="congress-trends"
      aria-labelledby="congress-trends-title"
    >
      <h2 id="congress-trends-title">{congressTrendCopy.title}</h2>
      <p>{congressTrendCopy.basis}</p>
      <p>{congressTrendCopy.limits(minCongressItems)}</p>
      <ol className="series-points">
        {rows.map((row) => (
          <li key={row.congress}>
            <h3>{congressLabel(row.congress)}</h3>
            <p>
              {row.presidents.join(" / ")} White House at roll calls ·{" "}
              {row.items} scored roll {row.items === 1 ? "call" : "calls"}
            </p>
            <p>
              {row.participants} {row.participants === 1 ? "member" : "members"}{" "}
              with scored roll-call votes
              {row.entered !== null &&
                ` · ${row.entered} new to this sample, ${row.left} absent since the previous Congress`}
            </p>
            {row.sparse ? (
              <p>
                <strong>Too few votes</strong>
              </p>
            ) : (
              (
                [
                  [
                    "Overall",
                    {
                      actions: row.own.actions + row.other.actions,
                      aligned: row.own.aligned + row.other.aligned,
                    },
                  ],
                  ["Own-party president", row.own],
                  ["Other-party president", row.other],
                ] as const
              ).map(([label, counts]) => {
                const percent = alignmentShare(counts);
                return (
                  <div className="series-result" key={label}>
                    <strong>{label}</strong>
                    {" · "}
                    {percent === null
                      ? "No scored roll-call votes"
                      : `${percentLabel(percent)} for reform · ${counts.aligned} of ${counts.actions}`}
                    {percent !== null && (
                      <div className="series-track" aria-hidden="true">
                        <div
                          className="motion-fill"
                          style={{ width: `${percent}%` }}
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </li>
        ))}
      </ol>
      {canDownloadPublication(publication) && (
        <button
          type="button"
          onClick={() =>
            download(
              `congress-vote-share-${publication.id}.csv`,
              congressAlignmentCsv(rows, publication, location.origin),
              "text/csv;charset=utf-8",
            )
          }
        >
          Download Congress vote share CSV
        </button>
      )}
    </section>
  );
}
