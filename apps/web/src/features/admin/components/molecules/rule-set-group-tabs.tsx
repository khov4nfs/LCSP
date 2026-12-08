"use client";

import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { RuleSetGroupTabsProps } from "../../types/compliance-rule-set-groups.types";

export function RuleSetGroupTabs({
  summary,
  items,
  value,
  onValueChange,
  children,
}: RuleSetGroupTabsProps) {
  return (
    <Tabs
      orientation="vertical"
      value={value}
      onValueChange={onValueChange}
      className="flex min-w-0 flex-col items-start gap-4 lg:flex-row lg:gap-6"
    >
      {/* Keep long group lists independently scrollable in both review modes. */}
      <div className="w-full min-w-0 rounded-xl border bg-card lg:sticky lg:top-4 lg:w-64 lg:shrink-0">
        <div className="border-b px-4 py-3 text-sm font-semibold">
          {summary}
        </div>
        <TabsList
          aria-label={summary}
          className="max-h-48 flex-col overflow-auto overscroll-contain border-0 p-2 lg:max-h-[calc(100dvh-12rem)]"
        >
          {items.map((item) => (
            <TabsTrigger
              key={item.value}
              value={item.value}
              aria-label={`${item.label} · ${item.countLabel}`}
              className="min-h-10 justify-between gap-2 rounded-lg border-0 px-3 py-2 text-start leading-snug whitespace-normal hover:bg-muted focus-visible:ring-inset data-active:bg-primary/10 data-active:font-semibold"
            >
              <span className="min-w-0">{item.label}</span>
              <Badge variant="secondary" className="tabular-nums">
                {item.count}
              </Badge>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {/* Retain Base UI's tab-to-panel associations while rendering only the selected rows. */}
      {items.map((item) => (
        <TabsContent
          key={item.value}
          value={item.value}
          keepMounted={false}
          className="w-full pt-0 lg:flex-1"
        >
          {item.value === value ? children : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}
