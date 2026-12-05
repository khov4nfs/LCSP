"use client";

import { useState, useSyncExternalStore } from "react";
import { PanelLeftIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { LCSPLogo } from "@/components/atoms/lcsp-logo";
import {
  LCSP_LOGO_SIZES,
  LCSP_LOGO_VARIANTS,
} from "@/components/types/lcsp-logo.types";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "@/lib/locale";
import { AdminBreadcrumbProvider } from "../../hooks/use-admin-breadcrumb-trail";
import { useAdminDesktop } from "../../hooks/use-admin-desktop";
import type { AdminShellProps } from "../../types/admin-shell.types";
import { AdminSidebar } from "./admin-sidebar";
import { resolveAdminBreadcrumb } from "../../config/admin-sidebar.config";
import { AdminBreadcrumb } from "../molecules/admin-breadcrumb";
import { AdminQuickActionsDialog } from "../molecules/admin-quick-actions-dialog";

export function AdminShell({ children }: AdminShellProps) {
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );
  const desktop = useAdminDesktop();
  const pathname = usePathname() ?? "/admin";
  const breadcrumb = resolveAdminBreadcrumb(pathname);
  const [navigationOpen, setNavigationOpen] = useState(false);

  return (
    // Provider scopes the in-page breadcrumb registrations (tabs, detail views) to this shell so the
    // header trail can follow navigation that does not change the URL.
    <AdminBreadcrumbProvider>
      {/* Inherit the active ThemeProvider mode uniformly across all admin routes;
          never force a route-local `.dark` class on /admin/billing. */}
    <div
      className="flex h-dvh w-full overflow-hidden bg-sidebar text-foreground antialiased selection:bg-primary/20"
      data-admin-shell
      data-admin-theme="default"
      data-locale={locale}
    >
      {desktop ? <AdminSidebar /> : null}
      {/* Why: the content pane used to be inset (lg:my-2 lg:mr-2) inside a rounded, bordered card, so dashboards never reached the viewport edges.
          How: the pane is now a flush, borderless column filling the whole shell (flex-1 + min-h-0/min-w-0) and clips its own overflow so only <main> can scroll.
          Invariant: the shell stays h-dvh/overflow-hidden, so no page-level scrollbar can appear next to the <main> one. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        {desktop ? (
          <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
            {/* Why/How: breadcrumb now composed from the shared shadcn Breadcrumb primitives
                (see AdminBreadcrumb) instead of hand-rolled links and "/" spans. */}
            <AdminBreadcrumb crumbs={breadcrumb} />
            <AdminQuickActionsDialog />
          </header>
        ) : null}
        {!desktop ? (
          <>
            <header className="flex shrink-0 items-center gap-3 border-b border-sidebar-border px-4 py-2">
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setNavigationOpen(true)}
                aria-label={resolveAppMessage(
                  "pages.admin.sidebar.navigationToggle",
                )}
                aria-expanded={navigationOpen}
              >
                <PanelLeftIcon />
              </Button>
              <LCSPLogo
                variant={LCSP_LOGO_VARIANTS.lockup}
                size={LCSP_LOGO_SIZES.md}
                label={resolveAppMessage("pages.admin.sidebar.logoLabel")}
              />
              <div className="ml-auto shrink-0"><AdminQuickActionsDialog /></div>
            </header>
            <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
              <SheetContent
                side="left"
                data-figma-node="1662:4763"
                data-figma-name="57 Admin · Mobile sidebar"
                className="max-w-full gap-0 p-0 data-[side=left]:w-68 border-r border-border bg-card"
              >
                <SheetHeader className="sr-only">
                  <SheetTitle>
                    {resolveAppMessage("pages.admin.sidebar.navigationAria")}
                  </SheetTitle>
                  <SheetDescription>
                    {resolveAppMessage("pages.admin.sidebar.sectionsAria")}
                  </SheetDescription>
                </SheetHeader>
                <AdminSidebar onNavigate={() => setNavigationOpen(false)} />
              </SheetContent>
            </Sheet>
          </>
        ) : null}
        <main
          key={locale}
          data-admin-content
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain"
        >
          {/* Why: dashboards must use the full width and height of the content pane with no surrounding padding or margin.
              How: <main> carries no padding and is the single vertical scroll container; the wrapper is flex-1 so short pages fill the height and long pages grow past it and scroll inside <main>.
              Invariant: pages must not add their own overflow-y/height-locked wrappers, or a second scrollbar would appear. */}
          {/* Why: with the pane padding removed, dashboard content touched the viewport edges.
              How: padding lives on this inner wrapper, inside the single scroll container, so content is inset while <main> still fills the full pane.
              Invariant: padding is not on <main>, so the scrollbar stays flush with the pane edge and there is still exactly one scroll. */}
          <div className="w-full min-w-0 flex-1 p-4 sm:p-6 lg:p-7">{children}</div>
        </main>
      </div>
    </div>
    </AdminBreadcrumbProvider>
  );
}
