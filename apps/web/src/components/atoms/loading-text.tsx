"use client";

import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

/**
 * Shared inline loading indicator that pairs status text with a right-aligned spinner
 * instead of trailing ellipsis characters.
 */
export function LoadingText({
  text,
  inlineEnd = false,
  className,
  spinnerClassName,
}: {
  text: string;
  inlineEnd?: boolean;
  className?: string;
  spinnerClassName?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span>{text}</span>
      {/* Place the spinner on the right of the loading copy and hide it from AT since visible text already announces state. */}
      <Spinner
        data-icon={inlineEnd ? "inline-end" : undefined}
        aria-hidden="true"
        className={cn("shrink-0", spinnerClassName)}
      />
    </span>
  );
}
