"use client";
import { CheckIcon, LoaderCircleIcon } from "lucide-react";
import type { ActionButtonProps } from "../types/action-button.types";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A visual primitive only: callers own requests and may mark completion only after their real action succeeds.
export function ActionButton({
  icon: Icon,
  busy = false,
  complete = false,
  busyLabel,
  disabled,
  children,
  className,
  type = "button",
  ...props
}: ActionButtonProps) {
  return (
    <Button
      {...props}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn("min-h-11 gap-2 rounded-md px-3 sm:min-h-9", className)}
    >
      {/* Place the loading spinner to the right of active status text while keeping idle/complete icons on the left. */}
      {!busy && complete ? (
        <CheckIcon className="size-4" aria-hidden="true" />
      ) : !busy ? (
        <Icon className="size-4" aria-hidden="true" />
      ) : null}
      {busy && busyLabel ? busyLabel : children}
      {busy ? (
        <LoaderCircleIcon
          data-icon="inline-end"
          className="size-4 motion-safe:animate-spin"
          aria-hidden="true"
        />
      ) : null}
    </Button>
  );
}
