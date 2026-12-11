"use client";

import type { MessageKey } from "@lcsp/i18n";
import Link from "next/link";
import { useState } from "react";
import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";
import { usePathname } from "next/navigation";
import { LCSPLogo } from "@/components/atoms/lcsp-logo";
import {
  LCSP_LOGO_SIZES,
  LCSP_LOGO_VARIANTS,
} from "@/components/types/lcsp-logo.types";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ADMIN_NAV_ITEMS, resolveAdminSection } from "../../config/admin-sidebar.config";
import type { AdminSidebarProps } from "../../types/admin-shell.types";
import { AdminAccountMenu } from "../organisms/admin-account-menu";

export function AdminSidebar({ onNavigate }: AdminSidebarProps) {
  const pathname = usePathname();
  const [aiOpen, setAiOpen] = useState(
    Boolean(
      pathname?.startsWith("/admin/ai-configuration") ||
        pathname?.startsWith("/admin/usage"),
    ),
  );
  const aiGroupHrefs = new Set(["/admin/ai-configuration", "/admin/usage"]);
  const aiGroupItems = ADMIN_NAV_ITEMS.filter((item) =>
    aiGroupHrefs.has(item.href),
  );
  return (
    <aside
      className="flex h-full min-h-0 w-[220px] max-w-full shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground select-none"
      aria-label={resolveAppMessage(
        "pages.admin.sidebar.navigationAria" as MessageKey,
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        {/* Brand Lockup & ADMIN Tag */}
        <div className="px-3.5 pt-3.5 pb-3">
          <div className="flex items-center gap-2.5">
            <LCSPLogo
              variant={LCSP_LOGO_VARIANTS.lockup}
              size={LCSP_LOGO_SIZES.md}
              label={resolveAppMessage(
                "pages.admin.sidebar.logoLabel" as MessageKey,
              )}
            />
          </div>
          <div className="mt-2.5 flex items-center">
            <span className="text-[10.5px] font-medium tracking-wider text-muted-foreground uppercase">
              {resolveAppMessage(
                "pages.admin.sidebar.adminBadge" as MessageKey,
              )}
            </span>
          </div>
        </div>

        {/* Navigation Rows */}
        <nav
          className="mt-1 flex flex-col gap-1 px-2"
          aria-label={resolveAppMessage(
            "pages.admin.sidebar.sectionsAria" as MessageKey,
          )}
        >
          {ADMIN_NAV_ITEMS.filter(
            (item) => !aiGroupHrefs.has(item.href),
          ).map((item) => {
            const Icon = item.icon;
            const isActive = resolveAdminSection(pathname)?.href === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={onNavigate}
                className={cn(
                  "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-[13px] font-medium transition-colors",
                  isActive
                    ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                )}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon
                  className={cn(
                    "size-4 shrink-0",
                    isActive
                      ? "text-sidebar-accent-foreground"
                      : "text-muted-foreground",
                  )}
                />
                <span>{resolveAppMessage(item.labelKey)}</span>
              </Link>
            );
          })}
          {aiGroupItems.length > 0 ? (
            <div className="space-y-1 pt-1">
              <button
                type="button"
                onClick={() => setAiOpen((prev) => !prev)}
                className="flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-md px-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
                aria-expanded={aiOpen}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <SlidersHorizontalIcon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">
                    {resolveAppMessage("pages.admin.aiConfiguration.title")}
                  </span>
                </span>
                <ChevronDownIcon
                  className={cn(
                    "size-4 shrink-0 transition-transform",
                    aiOpen ? "rotate-180" : "",
                  )}
                />
              </button>
              {aiOpen ? (
                <div className="ml-4 space-y-1 border-l border-border pl-2">
                  {aiGroupItems.map((item) => {
                    const Icon = item.icon;
                    const isActive =
                      resolveAdminSection(pathname)?.href === item.href;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={onNavigate}
                        className={cn(
                          "flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-[13px] font-medium transition-colors",
                          isActive
                            ? "bg-sidebar-accent font-semibold text-sidebar-accent-foreground shadow-xs"
                            : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
                        )}
                        aria-current={isActive ? "page" : undefined}
                      >
                        <Icon
                          className={cn(
                            "size-4 shrink-0",
                            isActive
                              ? "text-sidebar-accent-foreground"
                              : "text-muted-foreground",
                          )}
                        />
                        <span>{resolveAppMessage(item.labelKey)}</span>
                      </Link>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}
        </nav>
        {/* Why: product removed the "Quản trị hệ thống" divider + note block from the admin sidebar.
            How: the JSX and its i18n keys (administrationLabel/Description, incl. the shared
            i18n type) were deleted together. Invariant: nav links and account menu are unchanged. */}
      </div>

      <div className="mt-auto shrink-0 p-3">
        <AdminAccountMenu />
      </div>
    </aside>
  );
}
