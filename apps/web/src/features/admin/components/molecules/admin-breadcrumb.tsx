"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { AdminBreadcrumbCrumb } from "../../config/admin-sidebar.config";
import {
  useAdminBreadcrumbItems,
  type AdminBreadcrumbSiblingItem,
} from "../../hooks/use-admin-breadcrumb-trail";

interface AdminBreadcrumbProps {
  /** Route-derived trail below the fixed "Admin" root (see `resolveAdminBreadcrumb`). */
  readonly crumbs: readonly AdminBreadcrumbCrumb[];
}

type ResolvedCrumb = {
  readonly key: string;
  readonly label: string;
  readonly href?: string;
  readonly onSelect?: () => void;
  readonly siblings?: readonly AdminBreadcrumbSiblingItem[];
};

/**
 * Separator before a crumb that has sibling options: renders `ChevronRightIcon` when closed
 * and swaps to `ChevronDownIcon` with a shadcn `DropdownMenu` when opened, avoiding double
 * chevron icons (`v >`) next to the crumb label.
 */
function BreadcrumbSeparatorDropdown({
  label,
  siblings,
}: {
  readonly label: string;
  readonly siblings: readonly AdminBreadcrumbSiblingItem[];
}) {
  const [open, setOpen] = useState(false);

  return (
    <BreadcrumbSeparator role={undefined} aria-hidden={undefined}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={label}
              className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-popup-open:bg-accent data-popup-open:text-foreground"
            />
          }
        >
          {open ? (
            <ChevronDownIcon className="size-3.5" aria-hidden="true" />
          ) : (
            <ChevronRightIcon className="size-3.5" aria-hidden="true" />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-auto min-w-48">
          <DropdownMenuGroup>
            {siblings.map((sibling) =>
              sibling.href ? (
                <DropdownMenuItem
                  key={sibling.key}
                  render={<Link href={sibling.href} />}
                  className={cn(
                    sibling.active &&
                      "bg-accent font-medium text-accent-foreground",
                  )}
                >
                  {sibling.label}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem
                  key={sibling.key}
                  onClick={sibling.onSelect}
                  className={cn(
                    sibling.active &&
                      "bg-accent font-medium text-accent-foreground",
                  )}
                >
                  {sibling.label}
                </DropdownMenuItem>
              ),
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </BreadcrumbSeparator>
  );
}

/**
 * Why: the trail only described the URL, so deeper in-page levels (version, tab, inspected
 * rule, batch...) never appeared and switching between sibling admin pages required the sidebar.
 * How: renders "Admin" + route crumbs + the crumbs pages registered through
 * `useAdminBreadcrumbTrail`, all with the shared shadcn Breadcrumb primitives. When a crumb
 * declares `siblings`, the `ChevronRightIcon` separator before it acts as a shadcn
 * `DropdownMenuTrigger` and swaps to `ChevronDownIcon` while open.
 * Invariants: labels come from i18n keys or page data, never hardcoded (except the
 * existing "Admin" root); the list is `flex-nowrap` and the current item truncates so the
 * 48px header never wraps; exactly one element carries `aria-current="page"`.
 */
export function AdminBreadcrumb({ crumbs }: AdminBreadcrumbProps) {
  const pageItems = useAdminBreadcrumbItems();
  const resolved: ResolvedCrumb[] = [
    ...crumbs.map((crumb) => ({
      key: crumb.labelKey,
      label: resolveAppMessage(crumb.labelKey),
      href: crumb.destination,
      siblings: crumb.siblings?.map((sibling) => ({
        key: sibling.href,
        label: resolveAppMessage(sibling.labelKey),
        href: sibling.href,
        active: sibling.href === crumb.destination,
      })),
    })),
    ...pageItems,
  ];

  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap">
        <BreadcrumbItem className="shrink-0">
          {resolved.length === 0 ? (
            <BreadcrumbPage className="font-medium">Admin</BreadcrumbPage>
          ) : (
            <BreadcrumbLink render={<Link href="/admin" />}>Admin</BreadcrumbLink>
          )}
        </BreadcrumbItem>
        {resolved.map((crumb, index) => {
          const isCurrent = index === resolved.length - 1;
          return (
            <Fragment key={`${crumb.key}:${index}`}>
              {crumb.siblings && crumb.siblings.length > 0 ? (
                <BreadcrumbSeparatorDropdown
                  label={crumb.label}
                  siblings={crumb.siblings}
                />
              ) : (
                <BreadcrumbSeparator />
              )}
              {isCurrent ? (
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="truncate font-medium">
                    {crumb.label}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              ) : (
                <BreadcrumbItem className="max-w-56 min-w-0 shrink">
                  {crumb.onSelect ? (
                    <BreadcrumbLink
                      className="truncate"
                      render={<button type="button" onClick={crumb.onSelect} />}
                    >
                      {crumb.label}
                    </BreadcrumbLink>
                  ) : (
                    <BreadcrumbLink
                      className="truncate"
                      render={<Link href={crumb.href ?? "/admin"} />}
                    >
                      {crumb.label}
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
              )}
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}
