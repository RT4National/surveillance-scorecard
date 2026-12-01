import { useState } from "react";
import { percentLabel, seriesTrendCopy } from "../../core/copy";
import { publicationUrl } from "../../core/navigation";
import type { ReformCounts, SeriesTrend } from "../../core/seriesTrends";
import { useSeenOnce } from "./motion";

function ResultBar({
  counts,
  party,
}: {
  counts: ReformCounts;
  party?: string;
}) {
  const value = counts.cast ? (100 * counts.forReform) / counts.cast : null;
  return (
    <div className="series-result">
      <div>
        {party && <strong>{party} · </strong>}
        {value === null
          ? counts.didNotVote
            ? seriesTrendCopy.noYesOrNo
            : seriesTrendCopy.noRecords
          : seriesTrendCopy.share(
              percentLabel(value),
              counts.forReform,
              counts.cast,
            )}
      </div>
      {value !== null && (
        <div className="series-track" aria-hidden="true">
          <div className="motion-fill" style={{ width: `${value}%` }} />
        </div>
      )}
      {party && <small>{seriesTrendCopy.didNotVote(counts.didNotVote)}</small>}
    </div>
  );
}

export function SeriesTrends({
  series,
  publicationId,
}: {
  series: SeriesTrend[];
  publicationId?: string;
}) {
  const [split, setSplit] = useState(false);
  const [ref, seen] = useSeenOnce<HTMLElement>();
  if (!series.length) return null;
  return (
    <section
      ref={ref}
      className={`container series-trends${seen ? " motion-grow-x" : ""}`}
      aria-labelledby="series-trends-title"
    >
      <div className="series-heading">
        <h2 id="series-trends-title">{seriesTrendCopy.title}</h2>
        <label>
          <input
            type="checkbox"
            checked={split}
            onChange={(event) => setSplit(event.target.checked)}
          />{" "}
          Split by party
        </label>
      </div>
      <p>{seriesTrendCopy.basis}</p>
      {series.map((item) => (
        <section key={item.id}>
          <h3>
            {item.name} · {item.chamber}
          </h3>
          <p>{item.rationale}</p>
          <ol className="series-points">
            {item.points.map((point) => (
              <li key={point.voteId}>
                <a
                  href={publicationUrl(
                    `/scorecard/legislation/${encodeURIComponent(point.voteId)}`,
                    publicationId,
                  )}
                >
                  {point.date.slice(0, 4)} · {point.bill} · {point.title}
                </a>
                <p>{point.presidentParty} White House</p>
                {split ? (
                  Object.entries(point.byParty)
                    .filter(([, counts]) => counts.cast || counts.didNotVote)
                    .map(([party, counts]) => (
                      <ResultBar key={party} party={party} counts={counts} />
                    ))
                ) : (
                  <ResultBar counts={point.total} />
                )}
                {split && !point.total.cast && !point.total.didNotVote && (
                  <p>{seriesTrendCopy.noRecords}</p>
                )}
                {point.total.cast + point.total.didNotVote + point.notInOffice >
                  0 && (
                  <small>
                    {`${seriesTrendCopy.didNotVote(point.total.didNotVote)} · ${seriesTrendCopy.notInOffice(point.notInOffice)}`}
                  </small>
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}
