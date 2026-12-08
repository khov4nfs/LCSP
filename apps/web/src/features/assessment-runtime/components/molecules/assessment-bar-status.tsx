import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  BAR_STATUS_DOT_CLASSES,
  BAR_STATUS_TONES,
  type BarStatusTone,
} from "../../config/runtime-bar-status";

type BarStatusProps = {
  children: ReactNode;
  /** Replaces the tone dot, e.g. a spinner while the run is working. */
  indicator?: ReactNode;
  tone?: BarStatusTone;
};

/** The single polite live message of the interaction bar: what the run is doing right now. */
export function BarStatus({
  children,
  indicator,
  tone = BAR_STATUS_TONES.neutral,
}: BarStatusProps) {
  return (
    <p
      data-slot="bar-status"
      role="status"
      className="flex min-w-0 flex-1 items-center gap-2 text-sm text-muted-foreground"
    >
      {/* Keep the static tone dot at the start; place active loading spinners to the right of text. */}
      {indicator ? null : (
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", BAR_STATUS_DOT_CLASSES[tone])}
        />
      )}
      <span className="inline-flex min-w-0 items-center gap-2">
        <span>{children}</span>
        {indicator}
      </span>
    </p>
  );
}
