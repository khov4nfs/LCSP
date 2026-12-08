"use client";

import type { ReactNode } from "react";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export const ASSESSMENT_WORKSPACE_TABS = {
  overview: "overview",
  findings: "findings",
  select: "select",
  progress: "progress",
  requests: "requests",
  source: "source",
  report: "report",
} as const;

export type AssessmentWorkspaceTab =
  (typeof ASSESSMENT_WORKSPACE_TABS)[keyof typeof ASSESSMENT_WORKSPACE_TABS];

/**
 * Business purpose: Render the canonical Assessment Decision Workspace shell and `LCSP shadcn / Assessment tabs` (`1709:7794`) matching Figma Frame 78 (title, source subtitle, actions, scope banner, tabs).
 * Business rules:
 * - Provides keyboard-accessible tabs (`Overview`, `Findings`, `Information requests`, `Source & evidence`, `Report`) sharing the same assessment context.
 * - Shows the audit progress tab for assessments with an available run or an explicit progress link.
 * - Marks `data-surface="assessment-workspace"` so `CenterContentSlot` expands to full available width.
 * Execution flow:
 * 1. Render workspace header with the title, the repository / source subtitle and the supplied actions.
 * 2. Render the optional scope banner, then the `LCSP shadcn / Assessment tabs` bar with active indicator and open-request count.
 * 3. Render active tab content and sticky bottom interaction bar slot.
 * Failure cases:
 * - Zero open requests renders the `Information requests` tab without a non-zero count badge.
 * Side effects:
 * - Tab selection invokes `onTabChange(tab)`.
 */
export function AssessmentWorkspaceLayout({
  title,
  subtitle,
  actions,
  banner,
  activeTab,
  onTabChange,
  openRequestsCount,
  children,
  interactionBar,
  showProgress = false,
  showSelection = false,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  banner?: ReactNode;
  activeTab: AssessmentWorkspaceTab;
  onTabChange: (tab: AssessmentWorkspaceTab) => void;
  openRequestsCount: number;
  children: ReactNode;
  interactionBar?: ReactNode;
  showProgress?: boolean;
  showSelection?: boolean;
}) {
  const tabs: Array<{ id: AssessmentWorkspaceTab; label: string }> = [
    {
      id: ASSESSMENT_WORKSPACE_TABS.overview,
      label: resolveAppMessage("pages.assessmentWorkspace.tabs.overview"),
    },
    // Order the tabs by the assessment workflow, with supporting evidence last.
    ...(showSelection
      ? [
          {
            id: ASSESSMENT_WORKSPACE_TABS.select,
            label: resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.selectRules",
            ),
          },
        ]
      : []),
    ...(showProgress
      ? [
          {
            id: ASSESSMENT_WORKSPACE_TABS.progress,
            label: resolveAppMessage(
              "pages.assessmentWorkspace.selectedAudit.viewProgress",
            ),
          },
        ]
      : []),
    {
      id: ASSESSMENT_WORKSPACE_TABS.requests,
      label:
        openRequestsCount > 0
          ? `${resolveAppMessage("pages.assessmentWorkspace.tabs.requests")} (${openRequestsCount})`
          : resolveAppMessage("pages.assessmentWorkspace.tabs.requests"),
    },
    {
      id: ASSESSMENT_WORKSPACE_TABS.findings,
      label: resolveAppMessage("pages.assessmentWorkspace.tabs.findings"),
    },
    {
      id: ASSESSMENT_WORKSPACE_TABS.source,
      label: resolveAppMessage("pages.assessmentWorkspace.tabs.sourceEvidence"),
    },
    // Why: Dedicated Report tab houses final report output, interim preview, and download actions instead of crowding Information requests.
    // How: Append the i18n-localized report tab at the end of the assessment workflow tab bar.
    // Invariant: Tab key matches ASSESSMENT_WORKSPACE_TABS.report for URL query synchronization.
    {
      id: ASSESSMENT_WORKSPACE_TABS.report,
      label: resolveAppMessage("pages.assessmentWorkspace.tabs.report"),
    },
  ];

  return (
    <div
      data-surface="assessment-workspace"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="flex w-full flex-col gap-5">
          <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1 basis-72 space-y-1">
              <h1 className="font-heading text-3xl leading-tight font-semibold tracking-tight text-foreground">
                {title}
              </h1>
              {subtitle ? (
                <p className="text-sm text-muted-foreground">{subtitle}</p>
              ) : null}
            </div>
            {actions ? (
              <div className="flex shrink-0 flex-wrap items-center gap-3">
                {actions}
              </div>
            ) : null}
          </header>

          {banner}

          <div
            role="tablist"
            aria-label={title}
            className="inline-flex min-h-9 w-fit max-w-full flex-wrap items-center rounded-md bg-muted p-0.75"
          >
            {tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onTabChange(tab.id)}
                  className={cn(
                    "h-7.5 rounded-sm px-6 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                    selected
                      ? "border border-border bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div role="tabpanel">{children}</div>
        </div>
      </div>

      {interactionBar ? (
        <div className="shrink-0 border-t border-border bg-background">
          {interactionBar}
        </div>
      ) : null}
    </div>
  );
}
