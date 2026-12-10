import { copy } from "../../utils/conversation-copy";
import type {
  SearchEvidenceLocation,
  SearchEvidenceSummary,
} from "../../utils/search-evidence-presentation";
import { SourceExcerpt } from "./source-excerpt";

/** Searches whose first location opens by itself when the customer navigates to the record. */
const AUTO_OPENED_SEARCHES = 3;

const locationLabel = ({ path, startLine, endLine }: SearchEvidenceLocation) =>
  startLine === undefined
    ? path
    : `${path}:${startLine}${endLine && endLine > startLine ? `-${endLine}` : ""}`;

/**
 * Customer-readable search evidence: the scope searched, each search that found something with
 * its result count and the code it pointed at, and one collapsed line for the searches that found
 * nothing.
 */
export function SearchEvidenceSummaryView({
  summary,
  code,
}: {
  summary: SearchEvidenceSummary;
  /** Present when the recorded locations can be read; `focused` opens the first ones. */
  code?: { assessmentId: string; evidenceId: string; focused: boolean };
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
            <li key={`${query.label}:${index}`} className="flex flex-col gap-1">
              <span>
                {query.label} ·{" "}
                {copy("decision.searchResults", { count: query.resultCount })}
              </span>
              {code && query.locations ? (
                <div className="flex min-w-0 flex-col gap-1 border-l border-border/70 pl-2">
                  <span className="text-muted-foreground">
                    {copy("decision.code.locations")}
                  </span>
                  {query.locations.map((location) => (
                    <SourceExcerpt
                      key={location.match}
                      assessmentId={code.assessmentId}
                      evidenceId={code.evidenceId}
                      selection={{
                        query: location.query,
                        match: location.match,
                      }}
                      label={locationLabel(location)}
                      defaultOpen={
                        code.focused &&
                        index < AUTO_OPENED_SEARCHES &&
                        location === query.locations![0]
                      }
                    />
                  ))}
                </div>
              ) : null}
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
