"use client";

import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import {
  Compass,
  Users,
  BookOpen,
  Languages,
  Cpu,
  Receipt,
  ZapIcon,
} from "lucide-react";

import { QuickActionRow } from "@/components/molecules/quick-action-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const QUICK_ACTIONS = [
  {
    id: "operations",
    labelKey: "pages.admin.quickActions.items.operations.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.operations.description" as MessageKey,
    href: "/admin/overview",
    icon: Compass,
  },
  {
    id: "users",
    labelKey: "pages.admin.quickActions.items.users.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.users.description" as MessageKey,
    href: "/admin/users",
    icon: Users,
  },
  {
    id: "legal-source-versions",
    labelKey: "pages.admin.quickActions.items.legalSources.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.legalSources.description" as MessageKey,
    href: "/admin/legal-source-versions",
    icon: BookOpen,
  },
  {
    id: "translation",
    labelKey: "pages.admin.quickActions.items.translation.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.translation.description" as MessageKey,
    href: "/admin/compliance-rule-sets?view=governance",
    icon: Languages,
  },
  {
    id: "ai-usage",
    labelKey: "pages.admin.quickActions.items.aiUsage.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.aiUsage.description" as MessageKey,
    href: "/admin/usage",
    icon: Cpu,
  },
  {
    id: "billing",
    labelKey: "pages.admin.quickActions.items.billing.label" as MessageKey,
    descriptionKey:
      "pages.admin.quickActions.items.billing.description" as MessageKey,
    href: "/admin/billing",
    icon: Receipt,
  },
] as const;

/**
 * Business purpose: Provide keyboard-accessible quick navigation across Admin console destinations aligned to Figma overlay 1828:13667.
 * Business rules:
 * - Exposes only admin-authorized routes and closes the overlay immediately when any destination is selected.
 * - Reuses shared QuickActionRow (1828:13593) and semantic globals.css tokens.
 * Execution flow:
 * 1. Render trigger button for Quick actions.
 * 2. Render Dialog with accessible QuickActionRow links.
 * Failure cases:
 * - Controlled open state prevents orphaned modal overlays.
 * Side effects:
 * - Local open state toggle and Next.js route navigation.
 */
export function AdminQuickActionsDialog({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const triggerLabel = resolveAppMessage(
    "pages.admin.quickActions.trigger" as MessageKey,
  );
  const titleLabel = resolveAppMessage(
    "pages.admin.quickActions.title" as MessageKey,
  );
  const descriptionLabel = resolveAppMessage(
    "pages.admin.quickActions.description" as MessageKey,
  );

  return (
    <>
      <Button
        variant="outline"
        size="icon-sm"
        onClick={() => setOpen(true)}
        aria-label="Quick actions"
        data-figma-node="1828:13707"
        data-figma-name="Action / Quick actions"
        className={cn(
          "cursor-pointer rounded-lg border-border bg-background text-foreground shadow-xs hover:bg-muted",
          className,
        )}
      >
        <ZapIcon aria-hidden="true" />
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        {/* Why: DialogContent previously added p-6, which inset DialogHeader (which already has
            bg-primary/6 and px-6 py-5) and left the close button outside the header band.
            How: rely on DialogHeader + DialogBody padding directly, and stack DialogHeader as
            flex-col so title and description align vertically instead of side-by-side. */}
        <DialogContent
          data-figma-node="1828:13667"
          data-figma-name="Prototype overlay / Next quick actions · Admin"
          data-component="AdminQuickActionsDialog"
          className="max-w-146"
        >
          <DialogHeader className="flex-col gap-1">
            <DialogTitle className="text-xl font-bold tracking-tight text-foreground">
              {titleLabel}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {descriptionLabel}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="max-h-[min(65dvh,34rem)] overflow-y-auto">
            <nav
              aria-label={titleLabel}
              className="flex flex-col gap-2.5"
            >
              {QUICK_ACTIONS.map((action) => {
                const Icon = action.icon;
                return (
                  <QuickActionRow
                    key={action.id}
                    href={action.href}
                    label={resolveAppMessage(action.labelKey)}
                    description={resolveAppMessage(action.descriptionKey)}
                    icon={<Icon className="size-4" aria-hidden="true" />}
                    onClick={() => setOpen(false)}
                  />
                );
              })}
            </nav>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
