import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The one page container of the customer workspace screens (Assessments, Reports, Follow-up requests, Artifacts,
 * Legal library): same maximum width, centring, side gutters and vertical rhythm, so neighbouring pages line up.
 * `landmark` renders it as the page's `main` landmark; a page that already sits inside one uses a plain block.
 */
export function WorkspacePageContainer({
  children,
  landmark = true,
  className,
}: {
  children: ReactNode;
  landmark?: boolean;
  className?: string;
}) {
  const classes = cn(
    "mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-6 lg:px-6",
    className,
  );
  return landmark ? (
    <main className={classes}>{children}</main>
  ) : (
    <div className={classes}>{children}</div>
  );
}
