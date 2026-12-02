import type { MessageKey } from "@lcsp/i18n";
import {
  ActivityIcon,
  BookOpenIcon,
  LayoutDashboardIcon,
  ScaleIcon,
  UsersIcon,
  WalletCardsIcon,
} from "lucide-react";

export const ADMIN_NAV_ITEMS = [
  {
    href: "/admin",
    labelKey: "pages.admin.sidebar.navOverview",
    icon: LayoutDashboardIcon,
  },
  {
    href: "/admin/users",
    labelKey: "pages.admin.sidebar.navUserAccounts",
    icon: UsersIcon,
  },
  {
    href: "/admin/billing",
    labelKey: "pages.admin.sidebar.navBilling",
    icon: WalletCardsIcon,
  },
  {
    href: "/admin/legal-sources",
    labelKey: "pages.admin.sidebar.navLegalSources",
    icon: BookOpenIcon,
  },
  {
    href: "/admin/tracking",
    labelKey: "pages.workspace.tracking.adminTitle",
    icon: ActivityIcon,
  },
  {
    href: "/admin/usage",
    labelKey: "pages.admin.sidebar.navUsage",
    icon: ActivityIcon,
  },
  {
    href: "/admin/pricing",
    labelKey: "pages.admin.sidebar.navPricing",
    icon: ScaleIcon,
  },
  {
    href: "/admin/model-reconciliation",
    labelKey: "pages.admin.sidebar.navModelReconciliation",
    icon: ActivityIcon,
  },
] satisfies { href: string; labelKey: MessageKey; icon: typeof BookOpenIcon }[];

export const ADMIN_DESKTOP_MEDIA_QUERY = "(min-width: 64rem)";

/** Resolve nested legal-source routes and legacy rule-set routes to one navigation section. */
export function resolveAdminSection(pathname: string | null) {
  if (!pathname) return undefined;
  if (["/admin/legal-source-versions", "/admin/compliance-rule-sets"].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )) return ADMIN_NAV_ITEMS.find((item) => item.href === "/admin/legal-sources");
  return ADMIN_NAV_ITEMS.find((item) => item.href === "/admin"
    ? pathname === "/admin" || pathname === "/admin/" || pathname === "/admin/overview"
    : pathname === item.href || pathname.startsWith(`${item.href}/`));
}
