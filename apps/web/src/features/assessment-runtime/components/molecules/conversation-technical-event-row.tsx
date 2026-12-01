import { CopyTextButton } from "@/components/atoms/copy-text-button";
import { ASSESSMENT_ACTIVITY_OUTCOMES } from "@lcsp/contracts/assessment";
import { copy } from "../../utils/conversation-copy";
import type { TechnicalEventRow } from "../../utils/technical-event-presentation";

/**
 * One technical event as a readable line: time, action, tool, duration, results and tokens, with
 * identifiers tucked behind a nested disclosure. A failed step is marked by text, not colour alone.
 */
export function ConversationTechnicalEventRow({
  row,
}: {
  row: TechnicalEventRow;
}) {
  const summary = [row.toolPhrase, row.duration, row.resultCount, row.tokens]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const failed = row.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED;
  return (
    <li
      data-slot="technical-event"
      data-outcome={row.outcome ?? undefined}
      className="flex flex-col gap-0.5 break-words"
    >
      <p>
        <span className="tabular-nums">{row.time}</span> · {row.activity}
        {summary ? ` · ${summary}` : ""}
        {row.outcomeLabel ? (
          <span
            className={
              failed ? "font-medium text-status-danger" : "font-medium"
            }
          >
            {" "}
            · {row.outcomeLabel}
          </span>
        ) : null}
      </p>
      {row.identifiers.length > 0 ? (
        <details className="ml-3">
          <summary className="cursor-pointer list-none rounded-md select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
            {copy("work.technicalIdentifiers")}
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {row.identifiers.map((identifier) => (
              <li
                key={`${identifier.label}:${identifier.value}`}
                className="flex flex-wrap items-center gap-2"
              >
                <span>{identifier.label}</span>
                <code
                  data-slot="technical-event-identifier"
                  title={identifier.value}
                >
                  {identifier.shortValue}
                </code>
                <CopyTextButton
                  value={identifier.value}
                  copyLabel={copy("work.technicalCopyId", {
                    label: identifier.label,
                  })}
                  copiedLabel={copy("work.technicalCopied")}
                  failureLabel={copy("work.technicalCopyFailed")}
                />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}
