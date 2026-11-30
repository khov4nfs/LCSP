"use client";

import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { forwardRef, type ComponentPropsWithoutRef } from "react";

import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type SidebarAccountTriggerProps = ComponentPropsWithoutRef<"button"> & {
  open: boolean;
  userInitial: string;
  userName: string;
};

export const SidebarAccountTrigger = forwardRef<
  HTMLButtonElement,
  SidebarAccountTriggerProps
>(function SidebarAccountTrigger(
  { className, open, userInitial, userName, ...props },
  ref,
) {
  const ChevronIcon = open ? ChevronUpIcon : ChevronDownIcon;

  return (
    <button
      ref={ref}
      {...props}
      aria-expanded={open}
      aria-haspopup="menu"
      // No aria-label: the accessible name is the visible label + description (+ sr-only user name) so it contains the visible text.
      className={cn(
        "flex h-12 w-full items-center gap-2.5 rounded-sm px-1 text-left outline-none transition-colors",
        "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        "focus-visible:ring-2 focus-visible:ring-sidebar-ring",
        open ? "bg-sidebar-accent text-sidebar-accent-foreground" : null,
        className,
      )}
      data-component="SidebarAccountTrigger"
      data-state={open ? "active" : "default"}
      type="button"
    >
      <Avatar className="size-8 rounded-md after:rounded-md">
        <AvatarFallback className="rounded-md bg-brand-mint text-[11px] font-medium text-sidebar-foreground">
          {userInitial}
        </AvatarFallback>
      </Avatar>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[13px] leading-tight font-medium text-sidebar-foreground">
          {resolveAppMessage("pages.appShell.accountLabel")}
        </span>
        <span className="truncate text-[11px] leading-tight text-muted-foreground">
          {resolveAppMessage("pages.appShell.accountDescription")}
        </span>
        <span className="sr-only">{userName}</span>
      </span>
      <ChevronIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-sidebar-foreground/60"
        data-icon="inline-end"
      />
    </button>
  );
});
