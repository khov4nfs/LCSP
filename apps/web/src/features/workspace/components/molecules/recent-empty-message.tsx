"use client";

import { cn } from "@/lib/utils";
import { LoadingText } from "@/components/atoms/loading-text";

type RecentEmptyMessageProps = {
  open: boolean;
  text: string;
  loading?: boolean;
};

export function RecentEmptyMessage({
  open,
  text,
  loading = false,
}: RecentEmptyMessageProps) {
  return (
    <p
      className={cn(
        "px-3.5 text-[12.5px] leading-normal font-normal text-sidebar-foreground/50",
        open ? "mt-47" : "mt-7",
      )}
    >
      {/* Render inline spinner to the right of loading label instead of ellipsis. */}
      {loading ? <LoadingText text={text} /> : text}
    </p>
  );
}
