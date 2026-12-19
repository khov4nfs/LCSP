"use client";

import Link from "next/link";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";

import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { getAssessmentActiveHref } from "@/lib/api/workspace-client";
import { formatAssessmentDisplayName } from "@/lib/format-assessment-name";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

import type { AssessmentVersionGroup } from "../../types/workspace.types";
import { RecentAssessmentItem } from "./recent-assessment-item";

type RecentAssessmentGroupProps = {
  group: AssessmentVersionGroup;
  /** Pathname of the open route; the group auto-expands while one of its versions is open. */
  pathname: string;
  onNavigate?: () => void;
  suppressHover?: boolean;
};

/**
 * One assessment in the sidebar with its reassessment versions listed underneath.
 * Why: every reassessment is a separate Assessment row; showing each as its own recent made one
 * assessment look like several. How: the head row opens the newest version and a chevron expands
 * the "Version N" rows. Invariant: single-version groups render exactly like a plain recent item.
 */
export function RecentAssessmentGroup({
  group,
  pathname,
  onNavigate,
  suppressHover = false,
}: RecentAssessmentGroupProps) {
  const containsActive = group.versions.some(
    (version) => pathname === getAssessmentActiveHref(version),
  );
  // Manual toggle wins; otherwise follow the route so the open version is always visible.
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const open = manualOpen ?? containsActive;

  if (group.versions.length === 1) {
    const only = group.latest;
    return (
      <RecentAssessmentItem
        active={pathname === getAssessmentActiveHref(only)}
        assessment={only}
        label={group.title ? formatAssessmentDisplayName(group.title) : undefined}
        onNavigate={onNavigate}
        suppressHover={suppressHover}
      />
    );
  }

  const toggleLabel = resolveAppMessage("pages.appShell.versionsToggle");
  return (
    <Collapsible open={open} onOpenChange={setManualOpen}>
      <div
        className="group relative w-full"
        data-component="RecentAssessmentGroup"
      >
        <Link
          aria-current={
            pathname === getAssessmentActiveHref(group.latest)
              ? "page"
              : undefined
          }
          className={cn(
            "flex h-8.5 w-full items-center rounded-lg px-2.25 pr-9 text-[13.5px] leading-none text-sidebar-foreground/85 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            !suppressHover
              ? "hover:border hover:border-sidebar-border hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
              : null,
          )}
          href={getAssessmentActiveHref(group.latest)}
          onClick={onNavigate}
        >
          <span className="mr-2.25 size-1.75 shrink-0 rounded-full bg-brand" />
          <span className="min-w-0 flex-1 truncate font-normal">
            {formatAssessmentDisplayName(group.title)}
          </span>
        </Link>
        <CollapsibleTrigger
          aria-label={toggleLabel}
          className="absolute top-1/2 right-1 flex size-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-sidebar-foreground/70 outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          type="button"
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-4 transition-transform duration-150",
              open ? "rotate-0" : "-rotate-90",
            )}
          />
        </CollapsibleTrigger>
      </div>
      <CollapsiblePanel>
        <div className="mt-0.5 flex flex-col gap-1">
          {group.versions.map((version) => (
            <RecentAssessmentItem
              key={version.id}
              active={pathname === getAssessmentActiveHref(version)}
              assessment={version}
              label={resolveAppMessage("pages.appShell.versionLabel").replace(
                "{version}",
                String(version.version_number ?? 1),
              )}
              nested
              onNavigate={onNavigate}
              suppressHover={suppressHover}
            />
          ))}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}
