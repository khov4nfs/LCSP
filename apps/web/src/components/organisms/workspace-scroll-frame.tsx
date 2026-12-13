import type { ReactNode } from "react";
import { WorkspacePageContainer } from "@/components/atoms/workspace-page-container";

// Expand the workspace content slot and keep the full page reachable inside its clipped shell.
export function WorkspaceScrollFrame({ children }: { children: ReactNode }) {
  return (
    <div
      data-surface="assessment-workspace"
      className="h-full min-h-0 overflow-y-auto"
    >
      <WorkspacePageContainer landmark={false}>
        {children}
      </WorkspacePageContainer>
    </div>
  );
}
