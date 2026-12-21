"use client";
import { Controller, useFormContext, type FieldPath } from "react-hook-form";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { AI_FIELD_LABEL_KEYS } from "../../config/admin-ai-configuration.config";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";
import type { ReactNode } from "react";
export type AiCopyKey = keyof typeof AI_FIELD_LABEL_KEYS;
/**
 * Business purpose: Bind a labelled AI setting to the shared form without exposing a stored provider key.
 * Business rules: Secret fields start from safe defaults; blank secret entries mean preserve the existing key, not replace it with an empty string.
 * Execution flow: 1. Render the translated label. 2. Register text, number or secret input with the existing conversions.
 * Failure cases: Validation remains owned by the form schema; this field does not bypass it or substitute values.
 * Side effects: Updates local RHF state only; never calls an API or logs a value.
 */
export function AdminAiField({
  name,
  label,
  numeric = false,
  secret = false,
}: {
  name: FieldPath<AiConfigurationWrite>;
  label: AiCopyKey;
  numeric?: boolean;
  secret?: boolean;
}) {
  const form = useFormContext<AiConfigurationWrite>();
  return (
    <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
      <span>
        {resolveAppMessage(
          `pages.admin.aiConfiguration.${label}` as MessageKey,
        )}
      </span>
      <Input
        className={AI_SETTINGS_CONTROL_CLASS}
        type={secret ? "password" : numeric ? "number" : "text"}
        autoComplete={secret ? "new-password" : undefined}
        {...form.register(
          name,
          numeric
            ? // Empty optional thresholds must stay absent. Required limits still fail schema validation.
              {
                setValueAs: (value) =>
                  value === "" || value == null ? undefined : Number(value),
              }
            : secret
              ? { setValueAs: (value: string) => value.trim() || undefined }
              : {},
        )}
      />
      {/* Keep the cross-field validation visible in the editor after a rejected save. */}
      {label === "compactionTriggerTokens" &&
        form.getFieldState(name, form.formState).invalid && (
          <span role="alert" className="text-sm text-destructive">
            {resolveAppMessage("pages.admin.aiConfiguration.compactionInvalid")}
          </span>
        )}
    </label>
  );
}

/**
 * Business purpose: Bind model/connection choices consistently and preserve optional role inheritance.
 * Business rules: Form state owns the selected reference even when available options change temporarily; the existing role normalizer handles optional blanks before validation.
 * Execution flow: 1. Resolve the label. 2. Bind a controlled selection to form state. 3. Render supplied safe options.
 * Failure cases: Missing required defaults are still rejected by the full form schema.
 * Side effects: Changes only local form state, with no persistence or dispatch.
 */
export function AdminAiSelect({
  name,
  label,
  children,
}: {
  name: FieldPath<AiConfigurationWrite>;
  label: MessageKey;
  children: ReactNode;
}) {
  const form = useFormContext<AiConfigurationWrite>();
  return (
    <label className="grid min-w-0 gap-1.5 text-sm font-medium text-foreground">
      <span>{resolveAppMessage(label)}</span>
      {/* Native uncontrolled selects lose their visible selection when a referenced ID temporarily leaves the option list. */}
      <Controller
        name={name}
        control={form.control}
        render={({ field }) => (
          <select
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            value={typeof field.value === "string" ? field.value : ""}
            onChange={(event) => field.onChange(event.target.value)}
            className={`${AI_SETTINGS_CONTROL_CLASS} cursor-pointer`}
          >
            {children}
          </select>
        )}
      />
    </label>
  );
}

export function AdminAiToggle({
  name,
  label,
}: {
  name: FieldPath<AiConfigurationWrite>;
  label: MessageKey;
}) {
  const form = useFormContext<AiConfigurationWrite>();
  return (
    <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm text-foreground">
      <input
        className="size-4 shrink-0 accent-primary"
        type="checkbox"
        {...form.register(name)}
      />
      <span>{resolveAppMessage(label)}</span>
    </label>
  );
}
