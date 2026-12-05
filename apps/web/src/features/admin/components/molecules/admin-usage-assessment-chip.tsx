"use client";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { UsageAssessmentChipProps } from "../../types/admin-usage.types";
import { usageMessage as m } from "./admin-usage-chart";

// Show the active assessment without duplicating the filter form; the explicit remove action preserves other scope.
export function AdminUsageAssessmentChip({ name, onClear }: UsageAssessmentChipProps) {
  return <Button type="button" variant="secondary" size="sm" className="max-w-72 gap-2" onClick={onClear} aria-label={`${m("removeAssessmentFilter")}: ${name}`}>
    <span className="truncate">{m("assessmentId")}: {name}</span>
    <XIcon className="size-3.5 shrink-0" aria-hidden="true" />
  </Button>;
}
