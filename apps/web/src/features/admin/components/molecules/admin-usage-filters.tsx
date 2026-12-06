"use client";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  MODEL_ATTEMPT_STATUSES,
  USAGE_OPERATION_TYPES,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { FilterIcon, RotateCcwIcon } from "lucide-react";
import { resolveAppMessage } from "@/lib/i18n";
import {
  adminUsageFiltersSchema,
  toUsageFilterDefaults,
  type AdminUsageFilters,
} from "../../schemas/admin-usage.schema";
import { AI_ROLE_LABEL_KEYS } from "../../config/admin-ai-configuration.config";
import { usageFeatureLabel } from "../../utils/admin-usage-labels";
import {
  USAGE_FILTER_GROUPS,
  USAGE_FILTER_CONTROL_CLASS_NAME,
  USAGE_LATENCY_FILTER_FIELDS,
} from "../../config/admin-usage.config";
import type { UsageFiltersProps } from "../../types/admin-usage.types";
/**
 * Business purpose: Let administrators narrow usage by known dimensions and searchable assessment names.
 * Business rules:
 * - Filters remain draft until validated submission; fixed dimensions retain active legacy values.
 * - Assessment names are searched within the report inventory; at most twenty options render and the selected item is retained.
 * Execution flow: 1. Initialize applied values. 2. Search assessment labels or select dimensions. 3. Submit validated filters.
 * Failure cases:
 * - Invalid dates, email or latency intervals show the localized validation error without applying filters.
 * Side effects:
 * - Calls onApply after validation; does not fetch or mutate billing records.
 */
export function AdminUsageFiltersForm({
  onApply,
  query,
  assessments = [],
  emails = [],
  providers = [],
  models = [],
}: UsageFiltersProps) {
  // Search narrows the assessment inventory without altering the applied form selection.
  const [assessmentSearch, setAssessmentSearch] = useState("");
  const form = useForm<AdminUsageFilters>({
    resolver: zodResolver(adminUsageFiltersSchema),
    defaultValues: toUsageFilterDefaults(query),
  });
  const selectedAssessment = useWatch({
    control: form.control,
    name: "assessmentId",
  });
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  return (
    <form
      onSubmit={form.handleSubmit(onApply)}
      className="flex min-h-0 flex-1 flex-col"
    >
      {/* Scope controls scroll independently while the actions remain visible at the bottom. */}
      <div className="min-h-0 space-y-5 overflow-y-auto px-6 py-5">
        {USAGE_FILTER_GROUPS.map((group) => (
          <fieldset
            key={group.label}
            className="min-w-0 space-y-3 border-0 p-0"
          >
            <legend className="mb-3 text-sm font-semibold">
              {m(group.label)}
            </legend>
            <div
              className={`grid gap-3 sm:grid-cols-2 ${group.label === "filterExecution" ? "lg:grid-cols-3" : ""}`}
            >
              {group.fields.map((field) => (
                <label
                  key={field}
                  className={`min-w-0 space-y-1.5 text-sm ${field === "assessmentId" || field === "userEmail" ? "sm:col-span-2" : ""}`}
                >
                  <span className="block text-xs text-muted-foreground">
                    {m(field === "attemptStatus" ? "status" : field)}
                  </span>
                  {field === "attemptStatus" ? (
                    <select
                      aria-label={m("status")}
                      {...form.register(field)}
                      className={USAGE_FILTER_CONTROL_CLASS_NAME}
                    >
                      <option value="">{m("allValues")}</option>
                      {Object.values(MODEL_ATTEMPT_STATUSES).map((status) => (
                        <option key={status} value={status}>
                          {m(status)}
                        </option>
                      ))}
                    </select>
                  ) : field === "provider" ||
                    field === "model" ||
                    field === "operationType" ? (
                    <select
                      aria-label={m(field)}
                      className={USAGE_FILTER_CONTROL_CLASS_NAME}
                      {...form.register(field)}
                    >
                      <option value="">{m("allValues")}</option>
                      {[
                        ...new Set([
                          ...(field === "operationType"
                            ? Object.values(USAGE_OPERATION_TYPES)
                            : field === "provider"
                              ? providers
                              : models),
                          ...(query?.[field] ? [query[field]!] : []),
                        ]),
                      ].map((value) => (
                        <option key={value} value={value}>
                          {field === "operationType"
                            ? usageFeatureLabel(value)
                            : value}
                        </option>
                      ))}
                    </select>
                  ) : field === "agentRole" ? (
                    <select
                      aria-label={m(field)}
                      className={USAGE_FILTER_CONTROL_CLASS_NAME}
                      {...form.register(field)}
                    >
                      <option value="">{m("allValues")}</option>
                      {Object.entries(AI_ROLE_LABEL_KEYS).map(
                        ([role, label]) => (
                          <option key={role} value={role}>
                            {resolveAppMessage(label)}
                          </option>
                        ),
                      )}
                      {query?.agentRole &&
                      !(query.agentRole in AI_ROLE_LABEL_KEYS) ? (
                        <option value={query.agentRole}>
                          {query.agentRole}
                        </option>
                      ) : null}
                    </select>
                  ) : field === "assessmentId" ? (
                    <span className="grid gap-2 sm:grid-cols-2">
                      <Input
                        className={USAGE_FILTER_CONTROL_CLASS_NAME}
                        type="search"
                        aria-label={m("searchAssessments")}
                        placeholder={m("searchAssessments")}
                        value={assessmentSearch}
                        onChange={(event) =>
                          setAssessmentSearch(event.target.value)
                        }
                      />
                      <select
                        aria-label={m(field)}
                        className={USAGE_FILTER_CONTROL_CLASS_NAME}
                        {...form.register(field)}
                      >
                        <option value="">{m("allAssessments")}</option>
                        {assessments
                          .filter(
                            (item) =>
                              item.key !== "UNKNOWN" &&
                              (item.key === selectedAssessment ||
                                !assessmentSearch.trim() ||
                                item.label
                                  ?.toLocaleLowerCase()
                                  .includes(
                                    assessmentSearch.trim().toLocaleLowerCase(),
                                  )),
                          )
                          .sort((a, b) =>
                            a.key === selectedAssessment
                              ? -1
                              : b.key === selectedAssessment
                                ? 1
                                : (a.label ?? "").localeCompare(b.label ?? ""),
                          )
                          .slice(0, 20)
                          .map((item) => (
                            <option key={item.key} value={item.key}>
                              {item.label ?? m("assessmentUnavailable")}
                            </option>
                          ))}
                      </select>
                      <span className="text-xs text-muted-foreground sm:col-span-2">
                        {m("assessmentSearchHint")}
                      </span>
                    </span>
                  ) : (
                    <Input
                      className={USAGE_FILTER_CONTROL_CLASS_NAME}
                      type={
                        field === "from" || field === "to"
                          ? "date"
                          : field === "userEmailDomain"
                            ? "text"
                            : field === "userEmail"
                            ? "email"
                            : "number"
                      }
                      list={
                        field === "userEmail" ? "usage-user-emails" : undefined
                      }
                      {...form.register(field)}
                    />
                  )}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <datalist id="usage-user-emails">
          {emails.map((email) => (
            <option key={email} value={email} />
          ))}
        </datalist>
        <details className="border-t border-border pt-4">
          <summary className="cursor-pointer text-sm font-medium">
            {m("filterLatency")}
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {USAGE_LATENCY_FILTER_FIELDS.map((field) => (
              <label key={field} className="space-y-1.5 text-sm">
                <span className="block text-xs text-muted-foreground">
                  {m(field)}
                </span>
                {/* Native stepping stops at zero; the schema independently rejects negative, fractional and inverted bounds. */}
                <Input
                  className={USAGE_FILTER_CONTROL_CLASS_NAME}
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  aria-label={m(field)}
                  aria-invalid={Boolean(form.formState.errors[field])}
                  aria-describedby={
                    form.formState.errors[field] ? `${field}-error` : undefined
                  }
                  {...form.register(field)}
                />
                {form.formState.errors[field] ? (
                  <span
                    id={`${field}-error`}
                    role="alert"
                    className="block text-xs text-destructive"
                  >
                    {m(
                      field === "maxDurationMs" &&
                        form.formState.errors[field]?.message ===
                          "pages.admin.usage.invalidLatencyRange"
                        ? "invalidLatencyRange"
                        : "invalidLatency",
                    )}
                  </span>
                ) : null}
              </label>
            ))}
          </div>
        </details>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-border bg-card px-6 py-4">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            form.reset(toUsageFilterDefaults());
            setAssessmentSearch("");
          }}
        >
          <RotateCcwIcon className="size-4" aria-hidden="true" />
          {resolveAppMessage("pages.admin.actions.resetFilters")}
        </Button>
        {/* Match field height and give filter application the same explicit action affordance as other admin tools. */}
        <Button
          type="submit"
          className="min-h-11 gap-2 self-end rounded-md sm:min-h-10"
        >
          <FilterIcon className="size-4" aria-hidden="true" />
          {m("apply")}
        </Button>
      </div>
      {Object.keys(form.formState.errors).length ? (
        <p role="alert" className="shrink-0 px-6 pb-3 text-sm text-destructive">
          {m("invalidFilters")}
        </p>
      ) : null}
    </form>
  );
}
