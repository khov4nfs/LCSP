"use client";

import Link from "next/link";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { getAssessmentActiveHref } from "@/lib/api/workspace-client";
import { formatAssessmentDisplayName } from "@/lib/format-assessment-name";
import { cn } from "@/lib/utils";

import type { AssessmentSummary } from "../../types/workspace.types";
import { AssessmentActionsMenu } from "./assessment-actions-menu";

type RecentAssessmentItemProps = {
  active?: boolean;
  assessment: AssessmentSummary;
  /** Overrides the visible name (used for "Version N" rows nested under an assessment). */
  label?: string;
  /** Indents the row under its parent assessment group. */
  nested?: boolean;
  onNavigate?: () => void;
  suppressHover?: boolean;
};

export function RecentAssessmentItem({
  active = false,
  assessment,
  label,
  nested = false,
  onNavigate,
  suppressHover = false,
}: RecentAssessmentItemProps) {
  const href = getAssessmentActiveHref(assessment);
  const displayName = label ?? formatAssessmentDisplayName(assessment.name);

  return (
    <div
      className={cn("group relative w-full", nested ? "pl-4" : null)}
      data-component="RecentAssessmentItem"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Link
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-8.5 w-full items-center rounded-lg px-2.25 pr-9 text-[13.5px] leading-none text-sidebar-foreground/85 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                active
                  ? "bg-sidebar-accent text-sidebar-accent-foreground"
                  : null,
                !suppressHover
                  ? "hover:border hover:border-sidebar-border hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                  : null,
              )}
              data-hover-suppressed={suppressHover ? "true" : "false"}
              href={href}
              onClick={onNavigate}
            >
              <span className="mr-2.25 size-1.75 shrink-0 rounded-full bg-brand" />
              <span className="min-w-0 flex-1 truncate font-normal">
                {displayName}
              </span>
            </Link>
          }
        />
        <TooltipContent side="right">{displayName}</TooltipContent>
      </Tooltip>
      <AssessmentActionsMenu
        active={active}
        assessment={assessment}
        onNavigate={onNavigate}
        suppressHover={suppressHover}
      />
    </div>
  );
}
