import { create } from "zustand";

type WorkspaceUiState = {
  selectedAssessmentId?: string;
  selectedWorkspaceId?: string;
  selectedWorkspaceName?: string;
  // Why: Keep Platform sidebar collapse state across route transitions that remount AssessmentAppShell by route key.
  // How: Store a boolean flag in the workspace UI Zustand store (defaults to expanded).
  platformSectionCollapsed: boolean;
  setSelectedAssessmentId: (id?: string) => void;
  setSelectedWorkspace: (workspace?: { id: string; name: string }) => void;
  setPlatformSectionCollapsed: (collapsed: boolean) => void;
};

export const useWorkspaceUiStore = create<WorkspaceUiState>((set) => ({
  selectedAssessmentId: undefined,
  selectedWorkspaceId: undefined,
  selectedWorkspaceName: undefined,
  platformSectionCollapsed: false,
  setSelectedAssessmentId: (selectedAssessmentId) =>
    set({ selectedAssessmentId }),
  setSelectedWorkspace: (workspace) =>
    set({
      selectedWorkspaceId: workspace?.id,
      selectedWorkspaceName: workspace?.name,
    }),
  /**
   * Business purpose: Persist whether the customer sidebar Platform navigation group is collapsed.
   *
   * Business rules:
   * - Defaults to expanded so primary workspace destinations remain discoverable on initial load.
   * - Collapse state persists in client store across workspace route remounts without altering authorization or route access.
   *
   * Execution flow:
   * 1. Receive the boolean collapsed state from the sidebar collapsible trigger.
   * 2. Update `platformSectionCollapsed` in the workspace UI Zustand store.
   *
   * Failure cases:
   * - None: pure synchronous boolean state setter; no external I/O or validation failure paths.
   *
   * Side effects:
   * - Updates in-memory client Zustand store state only; no network, storage, or backend mutations.
   */
  setPlatformSectionCollapsed: (platformSectionCollapsed) =>
    set({ platformSectionCollapsed }),
}));
