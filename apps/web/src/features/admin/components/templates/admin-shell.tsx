"use client";

import { Fragment, useState, useSyncExternalStore } from "react";
import { PanelLeftIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import Link from "next/link";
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
import { useAdminDesktop } from "../../hooks/use-admin-desktop";
import type { AdminShellProps } from "../../types/admin-shell.types";
import { AdminSidebar } from "./admin-sidebar";
import { resolveAdminBreadcrumb } from "../../config/admin-sidebar.config";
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
    // Inherit the active ThemeProvider mode uniformly across all admin routes;
    // never force a route-local `.dark` class on /admin/billing.
    <div
      className="flex h-dvh w-full overflow-hidden bg-sidebar text-foreground antialiased selection:bg-primary/20"
      data-admin-shell
      data-admin-theme="default"
      data-locale={locale}
    >
      {desktop ? <AdminSidebar /> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background lg:my-2 lg:mr-2 lg:rounded-xl lg:border lg:border-border lg:overflow-hidden">
        {desktop ? (
          <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-card px-4">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <Link
                href="/admin"
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                {resolveAppMessage("pages.admin.sidebar.adminBreadcrumb")}
              </Link>
              {breadcrumb.map((crumb) => (
                <Fragment key={crumb.labelKey}>
                  <span aria-hidden="true">/</span>
                  {crumb.href ? (
                    <Link
                      href={crumb.href}
                      className="shrink-0 text-muted-foreground hover:text-foreground"
                    >
                      {resolveAppMessage(crumb.labelKey)}
                    </Link>
                  ) : (
                    <span aria-current="page" className="truncate font-medium">
                      {resolveAppMessage(crumb.labelKey)}
                    </span>
                  )}
                </Fragment>
              ))}
            </div>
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
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain px-4 py-6 sm:px-6 lg:px-7 lg:py-5"
        >
          {/* Allow admin dashboard content to span the full available viewport width inside the padded main area instead of capping at 1160px, eliminating horizontal side gaps on wide screens while keeping vertical scroll and shrink-0 behavior intact. */}
          <div className="w-full min-w-0 shrink-0">{children}</div>
        </main>
      </div>
    </div>
  );
}
