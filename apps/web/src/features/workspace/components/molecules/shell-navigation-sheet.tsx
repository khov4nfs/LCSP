"use client";

import type { ReactNode } from "react";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

type ShellNavigationSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
};

/**
 * Below the lg breakpoint the customer navigation (Figma "Customer navigation" overlay) is
 * shown as a left sheet that wraps the same sidebar content as the persistent desktop rail.
 */
export function ShellNavigationSheet({
  open,
  onOpenChange,
  title,
  description,
  children,
}: ShellNavigationSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="left" className="w-[min(88vw,320px)] p-0 lg:hidden">
        <SheetHeader className="sr-only">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}
