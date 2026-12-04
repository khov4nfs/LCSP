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

/** Rule-set workspace route; a child of the Legal Source Versions section. */
export const ADMIN_COMPLIANCE_RULE_SETS_HREF = "/admin/compliance-rule-sets";

export type AdminBreadcrumbCrumb = {
  labelKey: MessageKey;
  /** Destination to navigate back to; `null` marks the page the admin is currently on. */
  href: string | null;
};

/**
 * Business purpose: Let an Admin see where they are and jump back to any parent screen from the shell header trail.
 * Business rules:
 * - The trail always starts at the owning navigation section; Rule Set routes add a second "Rule sets" crumb under Legal Source Versions.
 * - A crumb is a link whenever the Admin is on a deeper route than that crumb; only the crumb for the current route is plain text.
 * - The Admin root alias `/admin/overview` counts as being on the Overview section itself.
 * Execution flow:
 * 1. Resolve the owning section; unknown routes yield an empty trail.
 * 2. Append the Rule Sets crumb when the route lives under the rule-set workspace.
 * 3. Clear the href of the last crumb when the route equals that crumb's own destination.
 * Failure cases:
 * - Missing pathname or an unknown route returns an empty trail so the header shows only the Admin root.
 * Side effects:
 * - Pure route matching; no navigation, persistence or network access.
 */
export function resolveAdminBreadcrumb(
  pathname: string | null,
): AdminBreadcrumbCrumb[] {
  const section = resolveAdminSection(pathname);
  if (!pathname || !section) return [];
  const path =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.slice(0, -1)
      : pathname;
  const trail: AdminBreadcrumbCrumb[] = [
    { labelKey: section.labelKey, href: section.href },
  ];
  if (
    path === ADMIN_COMPLIANCE_RULE_SETS_HREF ||
    path.startsWith(`${ADMIN_COMPLIANCE_RULE_SETS_HREF}/`)
  ) {
    trail.push({
      labelKey: "pages.complianceRuleSets.title",
      href: ADMIN_COMPLIANCE_RULE_SETS_HREF,
    });
  }
  const last = trail[trail.length - 1];
  const onLast =
    path === last.href ||
    (last.href === "/admin" && path === "/admin/overview");
  return onLast ? [...trail.slice(0, -1), { ...last, href: null }] : trail;
}
