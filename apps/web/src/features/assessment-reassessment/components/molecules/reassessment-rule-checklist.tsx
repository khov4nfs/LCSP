"use client";

import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { useState } from "react";
import { Controller, useFormContext } from "react-hook-form";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { REASSESSMENT_FIELDS } from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";

/**
 * Business purpose: Let the customer pick exactly which rules to assess again from the original catalog.
 * Business rules:
 * - Rules are found by name, not by technical id; at least one rule must stay selected.
 * - "Select shown" adds only what the current search shows and never hides or removes the rest.
 * - Rules that do not exist in the chosen legal version are explained on the review screen, not here.
 * Execution flow:
 * 1. Filter the catalog by the typed words. 2. Show each rule with a checkbox and the running count.
 * 3. Write the chosen rule ids to the form.
 * Failure cases:
 * - An empty selection is reported under the list by the form's validation.
 * Side effects:
 * - Updates the form field only.
 */
export function ReassessmentRuleChecklist({
  rules,
}: {
  rules: ReassessmentOptions["rules"];
}) {
  const locale = useAppLocale();
  const { control } = useFormContext<ReassessmentFormValues>();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const visible = rules.filter((rule) =>
    (rule.concept || rule.assessmentRuleId).toLowerCase().includes(needle),
  );

  return (
    <Controller
      control={control}
      name={REASSESSMENT_FIELDS.customRuleIds}
      render={({ field, fieldState }) => {
        const selected = new Set(field.value);
        const setSelected = (next: Set<string>) =>
          field.onChange(
            rules
              .map((rule) => rule.assessmentRuleId)
              .filter((id) => next.has(id)),
          );
        return (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="reassessment-rule-search">
                {reassessmentCopy(
                  locale,
                  "assessment.reassessment.scope.searchLabel",
                )}
              </Label>
              <Input
                id="reassessment-rule-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={reassessmentCopy(
                  locale,
                  "assessment.reassessment.scope.searchPlaceholder",
                )}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setSelected(
                    new Set([
                      ...selected,
                      ...visible.map((rule) => rule.assessmentRuleId),
                    ]),
                  )
                }
              >
                {reassessmentCopy(
                  locale,
                  "assessment.reassessment.scope.selectVisible",
                )}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelected(new Set())}
              >
                {reassessmentCopy(locale, "assessment.reassessment.scope.clearAll")}
              </Button>
              <p
                role="status"
                aria-live="polite"
                className="ml-auto text-sm text-muted-foreground"
              >
                {reassessmentCopy(
                  locale,
                  "assessment.reassessment.scope.selectedCount",
                  { selected: selected.size, total: rules.length },
                )}
              </p>
            </div>
            {visible.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {reassessmentCopy(locale, "assessment.reassessment.scope.noMatch")}
              </p>
            ) : (
              <ul
                aria-label={reassessmentCopy(
                  locale,
                  "assessment.reassessment.scope.listLabel",
                )}
                className="max-h-72 space-y-1 overflow-y-auto rounded-lg border border-border p-2"
              >
                {visible.map((rule) => {
                  const inputId = `reassessment-rule-${rule.assessmentRuleId}`;
                  return (
                    <li key={rule.assessmentRuleId}>
                      <label
                        htmlFor={inputId}
                        className="flex cursor-pointer items-start gap-3 rounded-sm px-2 py-1.5 text-sm hover:bg-muted"
                      >
                        <Checkbox
                          id={inputId}
                          checked={selected.has(rule.assessmentRuleId)}
                          onCheckedChange={(checked) => {
                            const next = new Set(selected);
                            if (checked) next.add(rule.assessmentRuleId);
                            else next.delete(rule.assessmentRuleId);
                            setSelected(next);
                          }}
                          className="mt-0.5"
                        />
                        <span className="min-w-0">
                          {rule.concept || rule.assessmentRuleId}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            {fieldState.error?.message ? (
              <FieldError>
                {resolveMessage(locale, fieldState.error.message as MessageKey)}
              </FieldError>
            ) : null}
          </div>
        );
      }}
    />
  );
}
