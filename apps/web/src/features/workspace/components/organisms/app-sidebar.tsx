"use client";

import Link from "next/link";
import { ChevronDownIcon, PlusIcon, SettingsIcon } from "lucide-react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";

import { LCSPLogo } from "@/components/atoms/lcsp-logo";
import {
  LCSP_LOGO_SIZES,
  LCSP_LOGO_VARIANTS,
} from "@/components/types/lcsp-logo.types";
import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
} from "@/features/settings/types/settings.types";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { primaryNavigation } from "../../config/app-shell-navigation";
import { useWorkspaceUiStore } from "../../stores/workspace-ui-store";

import {
  DEFAULT_RECENT_FILTERS,
  SIDEBAR_NAV_ITEM_VARIANTS,
  SIDEBAR_RECENT_LOAD_STATES,
  type RecentFilterKey,
  type RecentFilters,
  type SidebarRecentLoadState,
} from "../../types/recent-filter.types";
import type { AssessmentSummary } from "../../types/workspace.types";
import { getVisibleRecentAssessments } from "../../utils/recent-filter-utils";
import { groupAssessmentVersions } from "../../utils/group-assessment-versions";
import { RecentAssessmentGroup } from "../molecules/recent-assessment-group";
import { RecentEmptyMessage } from "../molecules/recent-empty-message";
import { RecentFilterPopover } from "../molecules/recent-filter-popover";
import { SidebarAccountMount } from "../molecules/sidebar-account-mount";
import { SidebarHeaderControls } from "../molecules/sidebar-header-controls";
import { SidebarNavItem } from "../molecules/sidebar-nav-item";

export { SIDEBAR_RECENT_LOAD_STATES } from "../../types/recent-filter.types";

type AppSidebarProps = {
  assessments: AssessmentSummary[];
  onNavigate?: () => void;
  onBack: () => void;
  onForward: () => void;
  onSignOut: () => void;
  onOpenSettings?: (section: SettingsSectionId) => void;
  onSearch: () => void;
  onToggleCollapse: () => void;
  pathname: string;
  recentLoadState?: SidebarRecentLoadState;
  signOutPending: boolean;
  userName?: string;
  accountControl?: ReactNode;
};

export function AppSidebar({
  accountControl,
  assessments,
  onBack,
  onForward,
  onNavigate,
  onSignOut,
  onOpenSettings,
  onSearch,
  onToggleCollapse,
  pathname,
  recentLoadState = SIDEBAR_RECENT_LOAD_STATES.idle,
  signOutPending,
  userName,
}: AppSidebarProps) {
  const [filters, setFilters] = useState<RecentFilters>(DEFAULT_RECENT_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);
  const resolvedUserName =
    userName?.trim() || resolveAppMessage("pages.appShell.productName");
  const userInitial = resolvedUserName.slice(0, 1).toUpperCase();
  const recentAssessments = useMemo(
    () => getVisibleRecentAssessments(assessments, filters),
    [assessments, filters],
  );
  // One entry per assessment, with its reassessment versions nested beneath it.
  const recentGroups = useMemo(
    () => groupAssessmentVersions(recentAssessments),
    [recentAssessments],
  );
  const newActive = pathname === "/assessments/new";
  const platformSectionCollapsed = useWorkspaceUiStore(
    (state) => state.platformSectionCollapsed,
  );
  const setPlatformSectionCollapsed = useWorkspaceUiStore(
    (state) => state.setPlatformSectionCollapsed,
  );
  const setRecentScrollTop = useWorkspaceUiStore(
    (state) => state.setRecentScrollTop,
  );
  const recentsScrollRef = useRef<HTMLDivElement | null>(null);
  const hasRestoredScrollRef = useRef(false);
  const platformToggleLabel = resolveAppMessage(
    platformSectionCollapsed
      ? "pages.appShell.platformExpand"
      : "pages.appShell.platformCollapse",
  );

  // Why: `AppShell` keys `AssessmentAppShell` by route/assessmentId, which unmounts and remounts `AppSidebar` when opening an assessment workspace.
  // How: Restore `recentScrollTop` synchronously before paint once the scrollable recents container mounts with assessment items, and track subsequent user scroll offsets.
  // Invariant: Restoration runs at most once per mounted sidebar instance so subsequent user scrolls or list updates are never overwritten.
  useLayoutEffect(() => {
    const scroller = recentsScrollRef.current;
    if (!scroller || hasRestoredScrollRef.current) return;
    hasRestoredScrollRef.current = true;
    const savedScrollTop = useWorkspaceUiStore.getState().recentScrollTop;
    if (savedScrollTop > 0) {
      scroller.scrollTop = savedScrollTop;
    }
  }, [recentLoadState, recentAssessments.length]);

  function handleRecentsScroll(event: UIEvent<HTMLDivElement>) {
    if (!hasRestoredScrollRef.current) return;
    setRecentScrollTop(event.currentTarget.scrollTop);
  }

  function updateFilter<Value extends string>(
    key: RecentFilterKey,
    value: Value,
  ) {
    setFilters((current) => ({
      ...current,
      [key]: value,
    }));
  }

  return (
    <nav
      aria-label={resolveAppMessage("pages.appShell.workspaceNavigation")}
      className="flex h-full min-h-0 w-full flex-col bg-sidebar text-sidebar-foreground"
      data-component="AppSidebar"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-3 py-3">
        <Link
          href="/workspace"
          onClick={onNavigate}
          className="flex min-w-0 items-center gap-2.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <LCSPLogo
            variant={LCSP_LOGO_VARIANTS.lockup}
            size={LCSP_LOGO_SIZES.md}
            decorative={false}
            label={resolveAppMessage("pages.appShell.productName")}
          />
          {/* Why: Keep only the LCSPLogo lockup in the sidebar header without redundant "Workspace" text. */}
        </Link>
      </div>

      <SidebarHeaderControls
        showToggle={false}
        onBack={onBack}
        onForward={onForward}
        onSearch={onSearch}
        onToggleCollapse={onToggleCollapse}
      />

      <div className="shrink-0 px-2 pt-3">
        {/* Why: Allow users to collapse Platform navigation links to allocate more vertical space to Recents.
            How: Drive Base UI Collapsible from workspace UI store so collapse state persists across route remounts while keeping "+ New" accessible. */}
        <Collapsible
          open={!platformSectionCollapsed}
          onOpenChange={(open) => setPlatformSectionCollapsed(!open)}
        >
          <div className="mb-1 flex h-7 items-center justify-between pl-2">
            <p className="text-xs font-semibold text-sidebar-foreground/65">
              {resolveAppMessage("pages.appShell.platformSection")}
            </p>
            <Tooltip>
              <TooltipTrigger
                render={
                  <CollapsibleTrigger
                    aria-label={platformToggleLabel}
                    className="flex size-7 cursor-pointer items-center justify-center rounded-md text-sidebar-foreground/70 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
                    data-platform-collapse-trigger="true"
                    type="button"
                  >
                    {/* Why: Point chevron upward (rotate-180) when Platform is collapsed and downward (rotate-0) when expanded. */}
                    <ChevronDownIcon
                      aria-hidden="true"
                      className={cn(
                        "size-4 transition-transform duration-150",
                        platformSectionCollapsed ? "rotate-180" : "rotate-0",
                      )}
                    />
                  </CollapsibleTrigger>
                }
              />
              <TooltipContent>{platformToggleLabel}</TooltipContent>
            </Tooltip>
          </div>

          <CollapsiblePanel>
            <div className="flex flex-col gap-1">
              {primaryNavigation.map((item) => {
                const Icon = item.icon;
                const active =
                  "exact" in item && item.exact
                    ? pathname === item.href
                    : pathname === item.href ||
                      pathname.startsWith(`${item.href}/`);
                const label = resolveAppMessage(
                  item.labelKey as Parameters<typeof resolveAppMessage>[0],
                );
                return (
                  <SidebarNavItem
                    key={item.href}
                    active={active}
                    href={item.href}
                    icon={<Icon className="size-4" />}
                    label={label}
                    tooltip={label}
                    variant={SIDEBAR_NAV_ITEM_VARIANTS.nav}
                    onNavigate={onNavigate}
                  />
                );
              })}
              {onOpenSettings ? (
                <SidebarNavItem
                  active={pathname === "/workspace/settings"}
                  icon={<SettingsIcon className="size-4" />}
                  label={resolveAppMessage("pages.appShell.settings")}
                  tooltip={resolveAppMessage("pages.appShell.settings")}
                  variant={SIDEBAR_NAV_ITEM_VARIANTS.nav}
                  onClick={() => onOpenSettings(SETTINGS_SECTION_IDS.general)}
                />
              ) : null}
            </div>
          </CollapsiblePanel>
        </Collapsible>

        <SidebarNavItem
          active={newActive}
          className={platformSectionCollapsed ? "mt-1.5" : "mt-2.5"}
          href="/assessments/new"
          icon={
            <span className="flex size-4.5 items-center justify-center rounded-full border border-sidebar-border">
              <PlusIcon className="size-3" />
            </span>
          }
          label={resolveAppMessage("pages.appShell.new")}
          onNavigate={onNavigate}
          variant={SIDEBAR_NAV_ITEM_VARIANTS.new}
        />
      </div>

      <section className="mt-3.5 flex min-h-0 flex-1 flex-col overflow-hidden px-2.5 pb-3">
        <div className="flex h-7 shrink-0 items-center">
          <h2 className="ml-2 flex-1 text-[13px] leading-none font-medium text-sidebar-foreground/60">
            {resolveAppMessage("pages.appShell.recents")}
          </h2>
          <RecentFilterPopover
            filters={filters}
            onOpenChange={setFilterOpen}
            onUpdateFilter={updateFilter}
            open={filterOpen}
          />
        </div>

        {recentLoadState === SIDEBAR_RECENT_LOAD_STATES.loading ? (
          <RecentEmptyMessage
            loading
            open={filterOpen}
            text={resolveAppMessage("pages.appShell.recentFilter.loading")}
          />
        ) : recentLoadState === SIDEBAR_RECENT_LOAD_STATES.error ? (
          <RecentEmptyMessage
            open={filterOpen}
            text={resolveAppMessage("pages.appShell.recentFilter.error")}
          />
        ) : recentAssessments.length > 0 ? (
          // Hide the native scrollbar while keeping versions reachable and preserving scroll position.
          <div
            ref={recentsScrollRef}
            data-slot="sidebar-recents-scroll"
            onScroll={handleRecentsScroll}
            className="mt-4 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain scrollbar-none"
          >
            {recentGroups.map((group) => (
              <RecentAssessmentGroup
                key={group.rootId}
                group={group}
                pathname={pathname}
                onNavigate={onNavigate}
                suppressHover={filterOpen}
              />
            ))}
          </div>
        ) : (
          <RecentEmptyMessage
            open={filterOpen}
            text={resolveAppMessage("pages.appShell.recentFilter.empty")}
          />
        )}
      </section>

      <div
        className="mt-auto shrink-0 border-t border-sidebar-border px-2 py-2.5"
        data-lcsp268-account-mount="true"
      >
        {accountControl ?? (
          <SidebarAccountMount
            onOpenSettings={onOpenSettings}
            onSignOut={onSignOut}
            signOutPending={signOutPending}
            userInitial={userInitial}
            userName={resolvedUserName}
          />
        )}
      </div>
    </nav>
  );
}
