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
  Sparkles,
} from "lucide-react";

import { QuickActionRow } from "@/components/molecules/quick-action-row";
import { Button } from "@/components/ui/button";
import {
  Dialog,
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
        size="sm"
        onClick={() => setOpen(true)}
        data-figma-node="1828:13707"
        data-figma-name="Action / Quick actions"
        className={cn(
          "h-8 cursor-pointer gap-1.5 rounded-lg border-border bg-background px-3 text-xs font-semibold text-foreground shadow-xs hover:bg-muted",
          className,
        )}
      >
        <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
        <span>{triggerLabel}</span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-figma-node="1828:13667"
          data-figma-name="Prototype overlay / Next quick actions · Admin"
          data-component="AdminQuickActionsDialog"
          className="max-w-146 rounded-2xl border-border bg-background p-6 shadow-2xl"
        >
          <DialogHeader className="space-y-1">
            <DialogTitle className="text-xl font-bold tracking-tight text-foreground">
              {titleLabel}
            </DialogTitle>
            <DialogDescription className="text-sm text-muted-foreground">
              {descriptionLabel}
            </DialogDescription>
          </DialogHeader>

          <nav
            aria-label={titleLabel}
            className="mt-4 grid max-h-95 grid-cols-1 gap-2.5 overflow-y-auto pr-1"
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
        </DialogContent>
      </Dialog>
    </>
  );
}
