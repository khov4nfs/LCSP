import { copy } from "../../utils/conversation-copy";
import type { SearchEvidenceSummary } from "../../utils/search-evidence-presentation";

/**
 * Customer-readable search evidence: the scope searched, each search that found something with
 * its result count, and one collapsed line for the searches that found nothing.
 */
export function SearchEvidenceSummaryView({
  summary,
}: {
  summary: SearchEvidenceSummary;
}) {
  return (
    <div
      data-slot="search-evidence"
      className="flex flex-col gap-1.5 text-xs text-muted-foreground"
    >
      {summary.scopes.length > 0 ? (
        <p>
          <span className="font-medium">{copy("decision.searchScopes")} </span>
          <span>{summary.scopes.join(", ")}</span>
        </p>
      ) : null}
      {summary.found.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {summary.found.map((query, index) => (
            <li key={`${query.label}:${index}`}>
              {query.label} ·{" "}
              {copy("decision.searchResults", { count: query.resultCount })}
            </li>
          ))}
        </ul>
      ) : null}
      {summary.empty.length > 0 ? (
        <details data-slot="search-evidence-empty">
          <summary className="cursor-pointer rounded-md select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {copy("decision.searchEmptyQueries", {
              count: summary.empty.length,
            })}
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5">
            {summary.empty.map((label, index) => (
              <li key={`${label}:${index}`}>{label}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
