import { create } from "zustand";

type WorkspaceUiState = {
  selectedAssessmentId?: string;
  selectedWorkspaceId?: string;
  selectedWorkspaceName?: string;
  // Why: Keep Platform sidebar collapse state across route transitions that remount AssessmentAppShell by route key.
  // How: Store a boolean flag in the workspace UI Zustand store (defaults to expanded).
  platformSectionCollapsed: boolean;
  // Why: Preserve the sidebar recent-assessments scroll offset when route transitions remount AssessmentAppShell by key.
  // How: Store the latest non-negative scrollTop in the workspace UI Zustand store and restore it on AppSidebar mount.
  recentScrollTop: number;
  setSelectedAssessmentId: (id?: string) => void;
  setSelectedWorkspace: (workspace?: { id: string; name: string }) => void;
  setPlatformSectionCollapsed: (collapsed: boolean) => void;
  setRecentScrollTop: (scrollTop: number) => void;
};

export const useWorkspaceUiStore = create<WorkspaceUiState>((set) => ({
  selectedAssessmentId: undefined,
  selectedWorkspaceId: undefined,
  selectedWorkspaceName: undefined,
  platformSectionCollapsed: false,
  recentScrollTop: 0,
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
  /**
   * Business purpose: Persist the vertical scroll offset of the sidebar recent-assessments list across route transitions.
   *
   * Business rules:
   * - Only finite, non-negative offsets are stored; invalid or negative values clamp to `0`.
   * - Scroll state lives solely in client memory across `AssessmentAppShell` route-key remounts without altering authorization or data fetching.
   *
   * Execution flow:
   * 1. Validate that the incoming `scrollTop` is finite and greater than zero, otherwise normalize to `0`.
   * 2. Store the normalized offset in `recentScrollTop` on the workspace UI Zustand store.
   *
   * Failure cases:
   * - Non-finite (`NaN`, `Infinity`) or negative inputs safely fall back to `0` without throwing.
   *
   * Side effects:
   * - Updates in-memory client Zustand store state only; performs no network, storage, or backend mutations.
   */
  setRecentScrollTop: (scrollTop) =>
    set({
      recentScrollTop:
        Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0,
    }),
}));
