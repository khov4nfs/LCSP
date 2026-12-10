"use client";

import { LOCALES, type Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import { ChevronDownIcon, PanelLeftIcon, ZapIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { NotificationBell } from "@/features/notifications/components/organisms/notification-bell";
import { SettingsModal } from "@/features/settings/components/organisms/settings-modal";
import {
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
} from "@/features/settings/types/settings.types";
import { LCSP_OPEN_SETTINGS_EVENT } from "@/features/settings/utils/open-settings-modal";
import { apiQueryKeys } from "@/lib/api/query-keys";
import { useSignOutMutation } from "@/lib/api/auth-queries";
import {
  useAssessmentsQuery,
  useWorkspaceQuery,
} from "@/lib/api/workspace-queries";
import { formatAssessmentDisplayName } from "@/lib/format-assessment-name";
import {
  getAppLocaleSnapshot,
  setAppLocale,
  subscribeToAppLocale,
} from "@/lib/locale";

import {
  buildShellBreadcrumb,
  resolveShellSectionTitle,
} from "../../utils/shell-breadcrumb";
import {
  WorkspaceBreadcrumbProvider,
  useWorkspaceBreadcrumbTrail,
} from "../../hooks/use-workspace-breadcrumb-trail";

import type {
  AppShellNavigationItem,
  AppShellNavigationSection,
} from "../../types/app-shell.types";
import {
  ASSESSMENT_LEFT_SIDEBAR_STATES,
  ASSESSMENT_RIGHT_PANEL_STATES,
  ASSESSMENT_SHELL_SCREENS,
  type AssessmentShellState,
} from "../../types/assessment-shell-state.types";
import { QuickActionsDialog } from "../molecules/quick-actions-dialog";
import { ShellHeaderMain } from "../molecules/shell-header-main";
import { ShellNavigationSheet } from "../molecules/shell-navigation-sheet";
import { SidebarHeaderControls } from "../molecules/sidebar-header-controls";
import { AppSidebar, SIDEBAR_RECENT_LOAD_STATES } from "./app-sidebar";
import { CenterContentSlot, LeftSidebarSlot } from "./assessment-shell-slots";

type AssessmentAppShellProps = {
  assessmentId?: string;
  children: ReactNode;
  sections: AppShellNavigationSection[];
};

function useSafeRouter() {
  try {
    return useRouter();
  } catch {
    return {
      back: () => {},
      forward: () => {},
      push: () => {},
      replace: () => {},
      refresh: () => {},
      prefetch: () => {},
    };
  }
}

/**
 * Business purpose: Render the canonical customer workspace shell with collapsible desktop navigation, mobile navigation sheet, breadcrumbs, Notification Center, Quick actions, and Settings modal.
 * Business rules:
 * - Header actions (NotificationBell, Zap Quick actions trigger, and locale switch) render identically across desktop and mobile viewports without responsive hiding.
 * - Left sidebar collapses completely on desktop while transferring Search/Back/Forward controls to the top bar.
 * Execution flow:
 * 1. Resolve workspace assessments, breadcrumbs, and shell open/collapsed states.
 * 2. Render shared AppSidebar (desktop slot + mobile sheet) and ShellHeaderMain with NotificationBell and Zap Quick actions trigger.
 * 3. Host SettingsModal and QuickActionsDialog overlays.
 * Failure cases:
 * - Unavailable assessment or workspace queries degrade inside sidebar/page content without hiding header controls.
 * Side effects:
 * - Persists locale/sidebar state and opens modals or navigation routes on user interaction.
 */
export function AssessmentAppShell({
  assessmentId,
  children,
  sections,
}: AssessmentAppShellProps) {
  const rawPathname = usePathname();
  const pathname = rawPathname ?? "/workspace";
  const router = useSafeRouter();
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );
  const t = (key: string) =>
    resolveMessage(locale, key as Parameters<typeof resolveMessage>[1]);
  const routeScreen = getRouteScreen(pathname, assessmentId);
  const [shellState, setShellState] = useState<AssessmentShellState>(() => ({
    screen: routeScreen,
    leftSidebar: ASSESSMENT_LEFT_SIDEBAR_STATES.open,
    // The runtime side panel is not part of the Figma assessment screens, so it is never opened.
    rightPanel: ASSESSMENT_RIGHT_PANEL_STATES.closed,
  }));
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<SettingsSectionId>(SETTINGS_SECTION_IDS.general);
  const queryClient = useQueryClient();
  const signOutMutation = useSignOutMutation();

  useEffect(() => {
    // Why: Allow deeply nested workspace panels (such as Discovery/RuleAudit top-up CTAs) to open the shared Settings modal directly.
    // How: Subscribe to the custom DOM event and open Settings at the requested section without leaving the route.
    // Invariant: Existing form selections remain intact underneath the modal dialog.
    function handleOpenSettingsEvent(event: Event) {
      const detail = (event as CustomEvent<{ section?: SettingsSectionId }>)
        .detail;
      setActiveSettingsSection(detail?.section ?? SETTINGS_SECTION_IDS.billing);
      setSettingsModalOpen(true);
      setMobileNavigationOpen(false);
    }

    window.addEventListener(LCSP_OPEN_SETTINGS_EVENT, handleOpenSettingsEvent);
    return () => {
      window.removeEventListener(
        LCSP_OPEN_SETTINGS_EVENT,
        handleOpenSettingsEvent,
      );
    };
  }, []);
  const assessmentsQuery = useAssessmentsQuery();
  const workspaceQuery = useWorkspaceQuery();
  const assessments =
    assessmentsQuery.data?.kind === "loaded"
      ? assessmentsQuery.data.assessments
      : [];
  const workspace =
    workspaceQuery.data?.kind === "loaded"
      ? workspaceQuery.data.workspace
      : undefined;
  const recentLoadState = assessmentsQuery.isLoading
    ? SIDEBAR_RECENT_LOAD_STATES.loading
    : assessmentsQuery.data?.kind === "error"
      ? SIDEBAR_RECENT_LOAD_STATES.error
      : SIDEBAR_RECENT_LOAD_STATES.idle;
  const assessmentSection = sections.find(
    (section) => section.kind === "assessment",
  );
  const workspaceSection = sections.find(
    (section) => section.kind === "workspace",
  );
  const assessment = assessmentId
    ? assessments.find((item) => item.id === assessmentId)
    : undefined;
  const activeAssessmentItem = assessmentSection?.items.find((item) =>
    isNavigationItemActive(pathname, item),
  );
  const activeWorkspaceItem = workspaceSection?.items.find((item) =>
    isNavigationItemActive(pathname, item),
  );
  const headerTitle = resolveShellSectionTitle({
    assessmentId,
    activeWorkspaceLabel: activeWorkspaceItem?.label,
    activeAssessmentLabel: activeAssessmentItem?.label,
    fallbackTitle: getFallbackHeaderTitle(pathname, locale),
  });
  // Keep the top-level section crumb ("Assessments") in headerBreadcrumb and register
  // the active assessment or creation route as a deeper crumb so the trail shows
  // "Workspace > Assessments > <name>".
  const headerBreadcrumb = buildShellBreadcrumb({
    rootLabel:
      workspaceSection?.label ?? t("pages.appShell.workspaceNavigation"),
    currentLabel: headerTitle,
  });
  const deeperAssessmentCrumb = assessment
    ? [{ key: "assessment", label: formatAssessmentDisplayName(assessment.name) }]
    : pathname === "/assessments/new"
      ? [{ key: "new-assessment", label: t("pages.appShell.quickActionNewAssessment") }]
      : null;
  const effectiveShellState: AssessmentShellState = {
    ...shellState,
    screen: routeScreen,
    rightPanel: assessmentId
      ? shellState.rightPanel
      : ASSESSMENT_RIGHT_PANEL_STATES.closed,
  };
  const leftCollapsed =
    effectiveShellState.leftSidebar ===
    ASSESSMENT_LEFT_SIDEBAR_STATES.collapsed;

  async function handleSignOut() {
    await signOutMutation.mutateAsync();
    // Use Next.js router navigation for internal routes instead of window.location.assign.
    router.push("/sign-in");
  }

  function toggleLeftSidebar() {
    setShellState((current) => ({
      ...current,
      leftSidebar:
        current.leftSidebar === ASSESSMENT_LEFT_SIDEBAR_STATES.open
          ? ASSESSMENT_LEFT_SIDEBAR_STATES.collapsed
          : ASSESSMENT_LEFT_SIDEBAR_STATES.open,
    }));
  }

  function openAssessmentSearch() {
    window.dispatchEvent(new Event("lcsp:search-assessments"));
  }

  function openSettings(section: SettingsSectionId) {
    setActiveSettingsSection(section);
    setSettingsModalOpen(true);
    setMobileNavigationOpen(false);
  }

  const navigation = (
    <AppSidebar
      assessments={assessments}
      onBack={() => router.back()}
      onForward={() => router.forward()}
      onNavigate={() => setMobileNavigationOpen(false)}
      onSearch={openAssessmentSearch}
      onSignOut={() => void handleSignOut()}
      onOpenSettings={openSettings}
      onToggleCollapse={() => setMobileNavigationOpen(false)}
      pathname={pathname}
      recentLoadState={recentLoadState}
      signOutPending={signOutMutation.isPending}
      userName={workspace?.user.display_name}
    />
  );

  return (
    <WorkspaceBreadcrumbProvider>
      <WorkspaceBreadcrumbTrailSync order={5} items={deeperAssessmentCrumb} />
      {/* The fixed shell contains overflow so only its designated content pane scrolls. */}
      <div
      className="fixed inset-0 flex min-h-0 w-full overflow-hidden bg-background"
      data-shell-screen={effectiveShellState.screen}
      data-left-sidebar={effectiveShellState.leftSidebar}
      data-right-panel={effectiveShellState.rightPanel}
      data-locale={locale}
    >
      <LeftSidebarSlot collapsed={leftCollapsed}>
        <AppSidebar
          assessments={assessments}
          onBack={() => router.back()}
          onForward={() => router.forward()}
          onSearch={openAssessmentSearch}
          onSignOut={() => void handleSignOut()}
          onOpenSettings={openSettings}
          onToggleCollapse={toggleLeftSidebar}
          pathname={pathname}
          recentLoadState={recentLoadState}
          signOutPending={signOutMutation.isPending}
          userName={workspace?.user.display_name}
        />
      </LeftSidebarSlot>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex h-12 shrink-0 items-center border-b border-border bg-card pr-4 pl-2.5">
          {/* Mobile: the trigger opens the navigation sheet (Customer navigation overlay). */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setMobileNavigationOpen(true)}
            aria-label={t("pages.appShell.sidebarToggle")}
            className="lg:hidden"
          >
            <PanelLeftIcon />
          </Button>
          {/* Desktop: the same Figma "Sidebar trigger" collapses or restores the left sidebar. */}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={toggleLeftSidebar}
            aria-label={t("pages.appShell.sidebarToggle")}
            className="hidden lg:inline-flex"
          >
            <PanelLeftIcon />
          </Button>
          <span
            aria-hidden="true"
            data-slot="shell-header-separator"
            className="mr-2 ml-1.5 h-4 w-px shrink-0 bg-border"
          />

          {leftCollapsed ? (
            <SidebarHeaderControls
              className="hidden px-0 lg:-ml-2 lg:flex"
              onBack={() => router.back()}
              onForward={() => router.forward()}
              onSearch={openAssessmentSearch}
              onToggleCollapse={toggleLeftSidebar}
              showDivider={false}
              showToggle={false}
            />
          ) : null}

          <ShellHeaderMain
            breadcrumb={headerBreadcrumb}
            currentHref={
              activeWorkspaceItem?.href ??
              (pathname.startsWith("/laws")
                ? "/laws"
                : pathname.startsWith("/assessments")
                  ? "/assessments"
                  : undefined)
            }
            siblings={workspaceSection?.items.map((item) => ({
              key: item.href,
              label: item.label,
              href: item.href,
              active: isNavigationItemActive(pathname, item),
            }))}
            actions={
              <>
                <NotificationBell />

                {/* Why: Replace visible "Thao tác nhanh" text with a compact Zap icon button next to NotificationBell across desktop and mobile.
                    How: Use icon-sm Button with ZapIcon and accessible aria-label wrapped in shadcn Tooltip instead of native HTML title.
                    Invariant: Preserves setQuickActionsOpen(true) behavior and keeps NotificationBell visible beside Quick actions on every viewport. */}
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        data-slot="quick-actions-trigger"
                        aria-label={t("pages.appShell.quickActions")}
                        onClick={() => setQuickActionsOpen(true)}
                      >
                        <ZapIcon className="size-4" aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipContent>
                    {t("pages.appShell.quickActions")}
                  </TooltipContent>
                </Tooltip>

                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={t("pages.appShell.localeSwitchLabel")}
                  onClick={() =>
                    setAppLocale(
                      locale === LOCALES[0] ? LOCALES[1] : LOCALES[0],
                    )
                  }
                  className="gap-1 text-xs font-normal text-muted-foreground"
                >
                  {locale.toUpperCase()}
                  <ChevronDownIcon aria-hidden="true" className="size-3" />
                </Button>
              </>
            }
          />
        </header>

        <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-muted/10">
          <CenterContentSlot key={locale} assessmentId={assessmentId}>
            {children}
          </CenterContentSlot>
        </div>
      </div>

      <ShellNavigationSheet
        open={mobileNavigationOpen}
        onOpenChange={setMobileNavigationOpen}
        title={t("pages.appShell.mobileTitle")}
        description={t("pages.appShell.mobileDescription")}
      >
        {navigation}
      </ShellNavigationSheet>

      <SettingsModal
        activeSection={activeSettingsSection}
        onOpenChange={(open) => {
          setSettingsModalOpen(open);
          if (!open) {
            // Refresh wallet balance after closing Settings so gated Discovery/Audit actions unlock immediately after top-up.
            void queryClient.invalidateQueries({
              queryKey: apiQueryKeys.billing.wallet(),
            });
          }
        }}
        onSectionChange={setActiveSettingsSection}
        open={settingsModalOpen}
      />

      <QuickActionsDialog
        open={quickActionsOpen}
        onOpenChange={setQuickActionsOpen}
        onOpenSettings={() => openSettings(SETTINGS_SECTION_IDS.general)}
      />
    </div>
    </WorkspaceBreadcrumbProvider>
  );
}

function WorkspaceBreadcrumbTrailSync({
  order,
  items,
}: {
  order: number;
  items: Parameters<typeof useWorkspaceBreadcrumbTrail>[1];
}) {
  useWorkspaceBreadcrumbTrail(order, items);
  return null;
}

function isNavigationItemActive(
  pathname: string,
  item: AppShellNavigationItem,
) {
  const [itemPath] = item.href.split("#");
  if (item.exact) return pathname === itemPath;
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`);
}

function t(key: string, currentLocale?: Locale) {
  return resolveMessage(
    currentLocale ?? getAppLocaleSnapshot(),
    key as Parameters<typeof resolveMessage>[1],
  );
}

function getRouteScreen(
  pathname: string,
  assessmentId?: string,
): AssessmentShellState["screen"] {
  if (assessmentId) return ASSESSMENT_SHELL_SCREENS.assessment;
  if (pathname === "/laws" || pathname.startsWith("/laws/")) {
    return ASSESSMENT_SHELL_SCREENS.legal;
  }
  if (pathname === "/workspace" || pathname.startsWith("/workspace/")) {
    return ASSESSMENT_SHELL_SCREENS.workspace;
  }
  if (pathname === "/assessments/new") return ASSESSMENT_SHELL_SCREENS.create;
  return ASSESSMENT_SHELL_SCREENS.directory;
}

function getFallbackHeaderTitle(pathname: string, locale?: Locale) {
  if (pathname === "/workspace/settings")
    return t("pages.appShell.settings", locale);
  if (pathname === "/laws" || pathname.startsWith("/laws/")) {
    return t("pages.appShell.legalLibrary", locale);
  }
  if (pathname === "/workspace" || pathname.startsWith("/workspace/")) {
    return t("pages.appShell.overview", locale);
  }
  return t("pages.appShell.assessments", locale);
}
