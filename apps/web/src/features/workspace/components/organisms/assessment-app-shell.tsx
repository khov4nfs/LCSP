"use client";

import { LOCALES, type Locale } from "@lcsp/contracts/shared";
import { resolveMessage } from "@lcsp/i18n";
import { ChevronDownIcon, PanelLeftIcon, PanelRightIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { AssessmentContextPanel } from "@/features/assessment-runtime";
import { SettingsModal } from "@/features/settings/components/organisms/settings-modal";
import {
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
} from "@/features/settings/types/settings.types";
import { useSignOutMutation } from "@/lib/api/auth-queries";
import {
  useAssessmentsQuery,
  useWorkspaceQuery,
} from "@/lib/api/workspace-queries";
import {
  getAppLocaleSnapshot,
  setAppLocale,
  subscribeToAppLocale,
} from "@/lib/locale";
import { cn } from "@/lib/utils";

import { buildShellBreadcrumb } from "../../utils/shell-breadcrumb";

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
import { SidebarHeaderControls } from "../molecules/sidebar-header-controls";
import { AppSidebar, SIDEBAR_RECENT_LOAD_STATES } from "./app-sidebar";
import {
  AssessmentRightPanelSlot,
  CenterContentSlot,
  LeftSidebarSlot,
} from "./assessment-shell-slots";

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
    rightPanel: assessmentId
      ? ASSESSMENT_RIGHT_PANEL_STATES.open
      : ASSESSMENT_RIGHT_PANEL_STATES.closed,
  }));
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [mobileRuntimeOpen, setMobileRuntimeOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [quickActionsOpen, setQuickActionsOpen] = useState(false);
  const [activeSettingsSection, setActiveSettingsSection] =
    useState<SettingsSectionId>(SETTINGS_SECTION_IDS.general);
  const signOutMutation = useSignOutMutation();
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
  const headerEyebrow =
    assessment?.name ??
    workspaceSection?.label ??
    t("pages.appShell.workspaceNavigation");
  const headerTitle =
    activeAssessmentItem?.label ??
    activeWorkspaceItem?.label ??
    getFallbackHeaderTitle(pathname, locale);
  // Figma header shows one line: "<workspace> / <current page or assessment>".
  const headerBreadcrumb = buildShellBreadcrumb({
    rootLabel: workspaceSection?.label ?? t("pages.appShell.workspaceNavigation"),
    currentLabel: assessment?.name ?? headerTitle,
  });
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
  const rightPanelOpen =
    Boolean(assessmentId) &&
    effectiveShellState.rightPanel === ASSESSMENT_RIGHT_PANEL_STATES.open;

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

  function toggleRightPanel() {
    setShellState((current) => ({
      ...current,
      rightPanel:
        current.rightPanel === ASSESSMENT_RIGHT_PANEL_STATES.open
          ? ASSESSMENT_RIGHT_PANEL_STATES.closed
          : ASSESSMENT_RIGHT_PANEL_STATES.open,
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
    <div
      className="flex h-svh min-h-0 w-full overflow-hidden bg-background"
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

          <div
            className={cn("min-w-0 flex-1", leftCollapsed ? "ml-8" : "ml-2")}
          >
            <p className="truncate text-sm font-medium text-foreground">
              {headerBreadcrumb}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {!assessmentId ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setQuickActionsOpen(true)}
              >
                {t("pages.appShell.quickActions")}
              </Button>
            ) : null}

            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t("pages.appShell.localeSwitchLabel")}
              onClick={() =>
                setAppLocale(locale === LOCALES[0] ? LOCALES[1] : LOCALES[0])
              }
              className="gap-1 text-xs font-normal text-muted-foreground"
            >
              {locale.toUpperCase()}
              <ChevronDownIcon aria-hidden="true" className="size-3" />
            </Button>

            {assessmentId ? (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => setMobileRuntimeOpen(true)}
                  aria-label={t("pages.appShell.runtimePanelTitle")}
                  className="xl:hidden"
                >
                  <PanelRightIcon />
                </Button>
                <Button
                  type="button"
                  variant={rightPanelOpen ? "secondary" : "ghost"}
                  size="icon-sm"
                  onClick={toggleRightPanel}
                  aria-label={t("pages.appShell.runtimePanelTitle")}
                  aria-pressed={rightPanelOpen}
                  className="hidden xl:inline-flex"
                >
                  <PanelRightIcon />
                </Button>
              </div>
            ) : null}
          </div>
        </header>

        <div className="flex h-full min-h-0 flex-1 overflow-hidden bg-muted/10">
          <CenterContentSlot key={locale} assessmentId={assessmentId}>
            {children}
          </CenterContentSlot>

          {assessmentId ? (
            <AssessmentRightPanelSlot open={rightPanelOpen}>
              <AssessmentContextPanel
                assessmentId={assessmentId}
                assessmentName={assessment?.name}
              />
            </AssessmentRightPanelSlot>
          ) : null}
        </div>
      </div>

      <Sheet open={mobileNavigationOpen} onOpenChange={setMobileNavigationOpen}>
        <SheetContent side="left" className="w-[min(88vw,320px)] p-0 lg:hidden">
          <SheetHeader className="sr-only">
            <SheetTitle>{t("pages.appShell.mobileTitle")}</SheetTitle>
            <SheetDescription>
              {t("pages.appShell.mobileDescription")}
            </SheetDescription>
          </SheetHeader>
          {navigation}
        </SheetContent>
      </Sheet>

      {assessmentId ? (
        <Sheet open={mobileRuntimeOpen} onOpenChange={setMobileRuntimeOpen}>
          <SheetContent side="right" className="w-[min(92vw,420px)] p-0">
            <SheetHeader className="sr-only">
              <SheetTitle>{t("pages.appShell.runtimePanelTitle")}</SheetTitle>
              <SheetDescription>{headerEyebrow}</SheetDescription>
            </SheetHeader>
            <AssessmentContextPanel
              assessmentId={assessmentId}
              assessmentName={assessment?.name}
            />
          </SheetContent>
        </Sheet>
      ) : null}

      <SettingsModal
        activeSection={activeSettingsSection}
        onOpenChange={setSettingsModalOpen}
        onSectionChange={setActiveSettingsSection}
        open={settingsModalOpen}
      />

      <QuickActionsDialog
        open={quickActionsOpen}
        onOpenChange={setQuickActionsOpen}
        onOpenSettings={() => openSettings(SETTINGS_SECTION_IDS.general)}
      />
    </div>
  );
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
