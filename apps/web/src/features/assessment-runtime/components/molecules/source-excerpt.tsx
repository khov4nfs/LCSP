"use client";

import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { AssessmentSourceExcerptQuery } from "@lcsp/contracts/assessment-domain";
import { Button } from "@/components/ui/button";
import { useAssessmentSourceExcerptQuery } from "@/lib/api/assessment-domain-queries";
import { cn } from "@/lib/utils";
import { copy } from "../../utils/conversation-copy";

type SourceExcerptProps = {
  assessmentId: string;
  evidenceId: string;
  selection: AssessmentSourceExcerptQuery;
  label: string;
  /** Opened without a click, for the location the customer just navigated to. */
  defaultOpen?: boolean;
};

/**
 * Business purpose: Let the customer read the lines of their own code that one evidence location points at.
 * Business rules: The code is read from the pinned commit only while the location is open; the highlighted lines are the ones the evidence named.
 * Execution flow: 1. Show the location as a toggle. 2. When open, fetch the excerpt. 3. Number the lines and mark the highlighted ones.
 * Failure cases: An unreadable location shows a plain explanation; the location label stays visible.
 * Side effects: A read-only request while open.
 */
export function SourceExcerpt({
  assessmentId,
  evidenceId,
  selection,
  label,
  defaultOpen = false,
}: SourceExcerptProps) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? defaultOpen;
  const excerpt = useAssessmentSourceExcerptQuery(
    assessmentId,
    evidenceId,
    selection,
    open,
  );
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;

  return (
    <div data-slot="source-excerpt" className="flex min-w-0 flex-col gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setChosen(!open)}
        className="h-auto min-h-7 justify-start gap-1 self-start px-1 text-left font-mono text-xs whitespace-normal break-all"
      >
        <Chevron className="size-3 shrink-0" aria-hidden="true" />
        {label}
      </Button>
      {!open ? null : excerpt.isPending ? (
        <p className="pl-5 text-xs text-muted-foreground">
          {copy("decision.code.loading")}
        </p>
      ) : excerpt.isError ? (
        <p className="pl-5 text-xs text-muted-foreground">
          {copy("decision.code.unavailable")}
        </p>
      ) : (
        <pre className="overflow-x-auto rounded-md border border-border/60 bg-muted/40 py-2 font-mono text-xs leading-relaxed">
          <code className="grid min-w-max">
            {excerpt.data.lines.map((line, index) => {
              const number = excerpt.data.firstLine + index;
              const highlight = excerpt.data.highlight;
              const marked =
                highlight !== null &&
                number >= highlight.startLine &&
                number <= highlight.endLine;
              return (
                <span
                  key={number}
                  data-highlighted={marked || undefined}
                  className={cn(
                    "flex gap-3 px-3",
                    marked && "bg-amber-200/50 dark:bg-amber-500/20",
                  )}
                >
                  <span className="w-10 shrink-0 text-right text-muted-foreground select-none">
                    {number}
                  </span>
                  <span className="whitespace-pre">{line}</span>
                </span>
              );
            })}
          </code>
        </pre>
      )}
    </div>
  );
}
