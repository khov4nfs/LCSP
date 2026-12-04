"use client";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { MODEL_ATTEMPT_STATUSES } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FilterIcon } from "lucide-react";
import { resolveAppMessage } from "@/lib/i18n";
import {
  adminUsageFiltersSchema,
  toUsageFilterDefaults,
  type AdminUsageFilters,
} from "../../schemas/admin-usage.schema";
import { AI_ROLE_LABEL_KEYS } from "../../config/admin-ai-configuration.config";
import { USAGE_FILTER_FIELDS } from "../../config/admin-usage.config";
import type { UsageFiltersProps } from "../../types/admin-usage.types";
export function AdminUsageFiltersForm({
  onApply,
  query,
  assessments = [],
  emails = [],
}: UsageFiltersProps) {
  const form = useForm<AdminUsageFilters>({
    resolver: zodResolver(adminUsageFiltersSchema),
    defaultValues: toUsageFilterDefaults(query),
  });
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  return (
    <form
      onSubmit={form.handleSubmit(onApply)}
      className="grid gap-3 sm:grid-cols-2"
    >
      {USAGE_FILTER_FIELDS.map((field) => (
        <label key={field} className="space-y-1 text-sm">
          <span>{m(field)}</span>
          {field === "agentRole" ? (
            <select aria-label={m(field)} className="min-h-11 w-full rounded-md border border-input bg-background px-3 sm:min-h-10" {...form.register(field)}>
              <option value="">{m("all")}</option>
              {Object.entries(AI_ROLE_LABEL_KEYS).map(([role, label]) => <option key={role} value={role}>{resolveAppMessage(label)}</option>)}
              {query?.agentRole && !(query.agentRole in AI_ROLE_LABEL_KEYS) ? <option value={query.agentRole}>{query.agentRole}</option> : null}
            </select>
          ) : field === "assessmentId" ? (
            <select
              aria-label={m(field)}
              className="min-h-11 w-full rounded-md border border-input bg-background px-3 sm:min-h-10"
              {...form.register(field)}
            >
              <option value="">{m("allAssessments")}</option>
              {assessments
                .filter((item) => item.key !== "UNKNOWN")
                .map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label ?? m("assessmentUnavailable")}
                  </option>
                ))}
            </select>
          ) : (
            <Input
              className="min-h-11 sm:min-h-10"
              type={
                field === "from" || field === "to"
                  ? "date"
                  : field === "userEmail"
                    ? "email"
                    : "text"
              }
              list={field === "userEmail" ? "usage-user-emails" : undefined}
              {...form.register(field)}
            />
          )}
        </label>
      ))}
      <datalist id="usage-user-emails">
        {emails.map((email) => (
          <option key={email} value={email} />
        ))}
      </datalist>
      <label className="space-y-1 text-sm">
        <span>{m("status")}</span>
        <select
          {...form.register("attemptStatus")}
          className="min-h-11 w-full rounded-md border border-input bg-background px-3 sm:min-h-10"
        >
          <option value="">{m("all")}</option>
          {Object.values(MODEL_ATTEMPT_STATUSES).map((s) => (
            <option key={s} value={s}>
              {m(s)}
            </option>
          ))}
        </select>
      </label>
      {/* Match field height and give filter application the same explicit action affordance as other admin tools. */}
      <Button
        type="submit"
        className="min-h-11 gap-2 self-end rounded-md sm:min-h-10"
      >
        <FilterIcon className="size-4" aria-hidden="true" />
        {m("apply")}
      </Button>
      {Object.keys(form.formState.errors).length ? (
        <p role="alert" className="text-sm text-destructive sm:col-span-2">
          {m("invalidFilters")}
        </p>
      ) : null}
    </form>
  );
}
