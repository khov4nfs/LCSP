"use client";

import { Fragment, useState, type ReactNode } from "react";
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
import { cn } from "@/lib/utils";

import {
  useWorkspaceBreadcrumbItems,
  type WorkspaceBreadcrumbSiblingItem,
} from "../../hooks/use-workspace-breadcrumb-trail";
import { SHELL_BREADCRUMB_SEPARATOR } from "../../utils/shell-breadcrumb";

export type ShellBreadcrumbSibling = WorkspaceBreadcrumbSiblingItem;

type ShellHeaderMainProps = {
  /** Already-composed single-line breadcrumb, e.g. "Workspace / Overview". */
  breadcrumb: string;
  /** Route for the top-level section crumb when deeper in-page crumbs follow it. */
  currentHref?: string;
  /** Optional sibling destinations rendered in a shadcn DropdownMenu on the separator. */
  siblings?: readonly ShellBreadcrumbSibling[];
  /** Right-hand controls (quick actions, locale switch, panel toggles). */
  actions: ReactNode;
};

/**
 * Interactive breadcrumb separator: renders `ChevronRightIcon` when closed and swaps to
 * `ChevronDownIcon` with a shadcn `DropdownMenu` of sibling workspace pages/tabs when opened.
 */
function WorkspaceBreadcrumbSeparatorDropdown({
  label,
  siblings,
}: {
  readonly label: string;
  readonly siblings: readonly ShellBreadcrumbSibling[];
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
 * Main row of the shared shell header: a shrinking, truncating shadcn Breadcrumb followed by a
 * fixed right-hand actions region. The breadcrumb is a `min-w-0 flex-1` child so it gives
 * way (ellipsis) before the actions are squeezed, and the actions keep a gap from it.
 */
export function ShellHeaderMain({
  breadcrumb,
  currentHref,
  siblings,
  actions,
}: ShellHeaderMainProps) {
  // Why: Render the header navigation using standard shadcn Breadcrumb primitives while
  // preserving the composed string prop contract for existing shell callers, and append
  // deeper page/tab crumbs registered via useWorkspaceBreadcrumbTrail.
  const trailItems = useWorkspaceBreadcrumbItems();
  const separatorIndex = breadcrumb.indexOf(SHELL_BREADCRUMB_SEPARATOR);
  const rootLabel =
    separatorIndex === -1
      ? breadcrumb.trim()
      : breadcrumb.slice(0, separatorIndex).trim();
  const sectionLabel =
    separatorIndex === -1
      ? ""
      : breadcrumb.slice(separatorIndex + SHELL_BREADCRUMB_SEPARATOR.length).trim();

  const segments: Array<{
    key: string;
    label: string;
    href?: string;
    onSelect?: () => void;
    siblings?: readonly ShellBreadcrumbSibling[];
  }> = [];

  if (sectionLabel && sectionLabel !== rootLabel) {
    segments.push({
      key: "section",
      label: sectionLabel,
      href: currentHref ?? "/workspace",
      siblings,
    });
  }
  for (const item of trailItems) {
    segments.push(item);
  }

  return (
    <>
      <div data-slot="shell-header-breadcrumb" className="ml-2 min-w-0 flex-1">
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap">
            {segments.length > 0 ? (
              segments.map((segment, index) => {
                const isFirst = index === 0;
                const isCurrent = index === segments.length - 1;
                return (
                  <Fragment key={`${segment.key}:${index}`}>
                    {!isFirst ? (
                      segment.siblings && segment.siblings.length > 0 ? (
                        <WorkspaceBreadcrumbSeparatorDropdown
                          label={segment.label}
                          siblings={segment.siblings}
                        />
                      ) : (
                        <BreadcrumbSeparator />
                      )
                    ) : null}
                    {isCurrent ? (
                      <BreadcrumbItem className="min-w-0">
                        <BreadcrumbPage className="truncate font-medium">
                          {segment.label}
                        </BreadcrumbPage>
                      </BreadcrumbItem>
                    ) : (
                      <BreadcrumbItem className="max-w-56 min-w-0 shrink">
                        {segment.onSelect ? (
                          <BreadcrumbLink
                            className="truncate"
                            render={
                              <button
                                type="button"
                                onClick={segment.onSelect}
                              />
                            }
                          >
                            {segment.label}
                          </BreadcrumbLink>
                        ) : (
                          <BreadcrumbLink
                            className="truncate"
                            render={
                              <Link href={segment.href ?? "/workspace"} />
                            }
                          >
                            {segment.label}
                          </BreadcrumbLink>
                        )}
                      </BreadcrumbItem>
                    )}
                    {isFirst && segment.siblings && segment.siblings.length > 0 ? (
                      <WorkspaceBreadcrumbSeparatorDropdown
                        label={segment.label}
                        siblings={segment.siblings}
                      />
                    ) : null}
                  </Fragment>
                );
              })
            ) : (
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="truncate font-medium">
                  {rootLabel}
                </BreadcrumbPage>
              </BreadcrumbItem>
            )}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
      <div
        data-slot="shell-header-actions"
        className="ml-3 flex shrink-0 items-center gap-2"
      >
        {actions}
      </div>
    </>
  );
}
