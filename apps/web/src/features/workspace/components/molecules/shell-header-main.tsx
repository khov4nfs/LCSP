import type { ReactNode } from "react";

type ShellHeaderMainProps = {
  /** Already-composed single-line breadcrumb, e.g. "Workspace / Overview". */
  breadcrumb: string;
  /** Right-hand controls (quick actions, locale switch, panel toggles). */
  actions: ReactNode;
};

/**
 * Main row of the shared shell header: a shrinking, truncating breadcrumb followed by a
 * fixed right-hand actions region. The breadcrumb is a `min-w-0 flex-1` child so it gives
 * way (ellipsis) before the actions are squeezed, and the actions keep a gap from it.
 */
export function ShellHeaderMain({ breadcrumb, actions }: ShellHeaderMainProps) {
  return (
    <>
      <div data-slot="shell-header-breadcrumb" className="ml-2 min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {breadcrumb}
        </p>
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
