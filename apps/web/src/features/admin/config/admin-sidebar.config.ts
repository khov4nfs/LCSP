import type { MessageKey } from "@lcsp/i18n";
import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "./legal-library-version.config";

/** Route of the legal discovery review page (new laws and library update alerts). */
const LEGAL_DISCOVERY_HREF = "/admin/legal-discovery";
import {
  ActivityIcon,
  MonitorIcon,
  BookOpenIcon,
  LayoutDashboardIcon,
  RadarIcon,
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
  // Give live telemetry its own destination in the sidebar and breadcrumb.
  {
    href: "/admin/monitoring",
    labelKey: "pages.admin.systemMonitoring.title",
    icon: MonitorIcon,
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
    href: LEGAL_DISCOVERY_HREF,
    labelKey: "pages.admin.sidebar.navLegalDiscovery",
    icon: RadarIcon,
  },
  {
    href: "/admin/tracking",
    labelKey: "pages.workspace.tracking.adminTitle",
    icon: ActivityIcon,
  },
  {
    href: "/admin/ai-configuration",
    labelKey: "pages.admin.aiConfiguration.title",
    icon: ScaleIcon,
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
  /**
   * The crumb's own route, kept even when `href` is `null`. Needed when an in-page trail
   * (see `useAdminBreadcrumbTrail`) goes deeper than the route: the route crumb is then no
   * longer the current page and must become a link back to `destination`.
   */
  destination: string;
  /** Sibling routes at this level so the crumb can offer a quick-switch DropdownMenu. */
  siblings?: readonly { labelKey: MessageKey; href: string }[];
};

/**
 * Static child routes that sit under a navigation section but have their own screen.
 * Why: these screens were invisible in the trail, so the header kept showing only the
 * outer section while the admin had already moved one level deeper.
 */
const ADMIN_STATIC_CHILD_CRUMBS = [
  {
    href: "/admin/usage/settings",
    labelKey: "pages.admin.usage.alertSettings",
  },
  {
    href: "/admin/tracking/capacity",
    labelKey: "pages.admin.capacity.title",
  },
] as const satisfies readonly { href: string; labelKey: MessageKey }[];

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
    {
      labelKey: section.labelKey,
      href: section.href,
      destination: section.href,
      // Expose all top-level admin sections in a breadcrumb dropdown so the admin can
      // switch between pages directly from the header trail.
      siblings: ADMIN_NAV_ITEMS.map((item) => ({
        labelKey: item.labelKey,
        href: item.href,
      })),
    },
  ];
  if (
    path === ADMIN_COMPLIANCE_RULE_SETS_HREF ||
    path.startsWith(`${ADMIN_COMPLIANCE_RULE_SETS_HREF}/`)
  ) {
    trail.push({
      labelKey: "pages.complianceRuleSets.title",
      href: ADMIN_COMPLIANCE_RULE_SETS_HREF,
      destination: ADMIN_COMPLIANCE_RULE_SETS_HREF,
    });
  }
  for (const child of ADMIN_STATIC_CHILD_CRUMBS) {
    if (path === child.href || path.startsWith(`${child.href}/`)) {
      trail.push({
        labelKey: child.labelKey,
        href: child.href,
        destination: child.href,
      });
    }
  }
  const last = trail[trail.length - 1];
  const onLast =
    path === last.href ||
    (last.href === "/admin" && path === "/admin/overview");
  return onLast ? [...trail.slice(0, -1), { ...last, href: null }] : trail;
}
