import { CopyTextButton } from "@/components/atoms/copy-text-button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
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
      {/* Keep the target readable inline and expose the same value on hover or keyboard focus. */}
      {row.target ? (
        <p
          data-slot="technical-event-target"
          className="ml-3 font-mono break-all"
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  tabIndex={0}
                  className="rounded-sm focus-visible:outline-ring"
                />
              }
            >
              <span className="sr-only">{copy("work.technicalTargetLabel")}: </span>
              {row.target}
            </TooltipTrigger>
            <TooltipContent className="font-mono break-all">
              {row.target}
            </TooltipContent>
          </Tooltip>
        </p>
      ) : null}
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
                {/* Keep the summary short while making the full copyable ID available on focus. */}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        tabIndex={0}
                        className="rounded-sm focus-visible:outline-ring"
                      />
                    }
                  >
                    <code data-slot="technical-event-identifier">
                      {identifier.shortValue}
                    </code>
                  </TooltipTrigger>
                  <TooltipContent className="font-mono break-all">
                    {identifier.value}
                  </TooltipContent>
                </Tooltip>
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
