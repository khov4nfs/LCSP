import type { MessageKey } from "@lcsp/i18n";
import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "./legal-library-version.config";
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
    href: LEGAL_LIBRARY_VERSION_LIST_HREF,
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

/** Route prefixes that belong to the Legal Source Versions navigation section. */
const LEGAL_SOURCE_SECTION_PREFIXES = [
  LEGAL_LIBRARY_VERSION_LIST_HREF,
  "/admin/compliance-rule-sets",
] as const;

/**
 * Business purpose: Highlight the Admin navigation section that owns the current route.
 * Business rules:
 * - The version list, its nested version/document routes and the rule-set routes all belong to the Legal Source Versions section; the retired Legal Source list and detail routes redirect to the version list before any section is rendered.
 * - The overview item matches only the Admin root and its overview alias; other items match their route and nested routes.
 * Execution flow:
 * 1. Return no section without a pathname.
 * 2. Map legal-source section prefixes to the version list item.
 * 3. Otherwise match the first item by exact route or nested prefix.
 * Failure cases:
 * - Unknown routes resolve to undefined so no item is highlighted.
 * Side effects:
 * - Pure route matching.
 */
export function resolveAdminSection(pathname: string | null) {
  if (!pathname) return undefined;
  if (LEGAL_SOURCE_SECTION_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )) return ADMIN_NAV_ITEMS.find((item) => item.href === LEGAL_LIBRARY_VERSION_LIST_HREF);
  return ADMIN_NAV_ITEMS.find((item) => item.href === "/admin"
    ? pathname === "/admin" || pathname === "/admin/" || pathname === "/admin/overview"
    : pathname === item.href || pathname.startsWith(`${item.href}/`));
}
