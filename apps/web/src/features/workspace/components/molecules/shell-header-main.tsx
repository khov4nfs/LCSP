import type { ReactNode } from "react";
import Link from "next/link";

import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

import { SHELL_BREADCRUMB_SEPARATOR } from "../../utils/shell-breadcrumb";

type ShellHeaderMainProps = {
  /** Already-composed single-line breadcrumb, e.g. "Workspace / Overview". */
  breadcrumb: string;
  /** Right-hand controls (quick actions, locale switch, panel toggles). */
  actions: ReactNode;
};

/**
 * Main row of the shared shell header: a shrinking, truncating shadcn Breadcrumb followed by a
 * fixed right-hand actions region. The breadcrumb is a `min-w-0 flex-1` child so it gives
 * way (ellipsis) before the actions are squeezed, and the actions keep a gap from it.
 */
export function ShellHeaderMain({ breadcrumb, actions }: ShellHeaderMainProps) {
  // Why: Render the header navigation using standard shadcn Breadcrumb primitives while
  // preserving the composed string prop contract for existing shell callers.
  const separatorIndex = breadcrumb.indexOf(SHELL_BREADCRUMB_SEPARATOR);
  const rootLabel =
    separatorIndex === -1
      ? breadcrumb.trim()
      : breadcrumb.slice(0, separatorIndex).trim();
  const currentLabel =
    separatorIndex === -1
      ? ""
      : breadcrumb.slice(separatorIndex + SHELL_BREADCRUMB_SEPARATOR.length).trim();

  return (
    <>
      <div data-slot="shell-header-breadcrumb" className="ml-2 min-w-0 flex-1">
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap">
            {currentLabel && currentLabel !== rootLabel ? (
              <>
                <BreadcrumbItem className="shrink-0">
                  <BreadcrumbLink render={<Link href="/workspace" />}>
                    {rootLabel}
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem className="min-w-0">
                  <BreadcrumbPage className="truncate font-medium">
                    {currentLabel}
                  </BreadcrumbPage>
                </BreadcrumbItem>
              </>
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
