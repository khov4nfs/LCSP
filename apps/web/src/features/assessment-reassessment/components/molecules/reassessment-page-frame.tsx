import type { ReactNode } from "react";

import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";

/**
 * The frame of the reassessment screen: the standard workspace page width, and its own vertical scrollbar.
 * The assessment shell clips an assessment route's content and narrows it to a reading column, so a page that wants the
 * same width as the other workspace pages marks itself as a full-width surface and scrolls inside the clipped area.
 * Without the scrollbar the lower sections (legal version, rules, start) cannot be reached.
 */
export function ReassessmentPageFrame({ children }: { children: ReactNode }) {
  return (
    <div
      data-surface="assessment-workspace"
      className="h-full min-h-0 overflow-y-auto"
    >
      <WorkspacePageContainer landmark={false}>{children}</WorkspacePageContainer>
    </div>
  );
}
