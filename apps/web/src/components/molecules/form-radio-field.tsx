"use client";

import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { Controller, useFormContext, type FieldValues } from "react-hook-form";

import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { FormRadioFieldProps } from "@/components/types/form-radio-field.types";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";

/**
 * Business purpose: Let a customer pick exactly one choice, each explained in plain words, with any follow-up input
 * shown only under the choice that needs it.
 * Business rules:
 * - Bound to the surrounding react-hook-form context; the group is named by its legend for assistive technology.
 * - The selected choice is highlighted and its extra controls are the only ones rendered.
 * - Validation text is a message key resolved in the active locale and linked to the group for assistive technology.
 * Execution flow:
 * 1. Read the field and its error from the form context.
 * 2. Render one card per option with its label, helper text and, when selected, its extra controls.
 * 3. Write the chosen value to the form and notify the caller.
 * Failure cases:
 * - An invalid value shows the resolver's message key under the group; nothing else is blocked.
 * Side effects:
 * - Updates the form field on selection; no persistence.
 */
export function FormRadioField<T extends FieldValues>({
  name,
  id,
  legendKey,
  legendSuffix,
  descriptionKey,
  options,
  onValueChange,
}: FormRadioFieldProps<T>) {
  const { control, formState } = useFormContext<T>();
  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={!!fieldState.error}>
          <p id={`${id}-legend`} className="text-sm leading-snug font-medium">
            {resolveMessage(appLocale, legendKey)}
            {legendSuffix ? (
              <span className="ml-2 font-normal break-all text-muted-foreground">
                {legendSuffix}
              </span>
            ) : null}
          </p>
          {descriptionKey ? (
            <FieldDescription id={`${id}-description`}>
              {resolveMessage(appLocale, descriptionKey)}
            </FieldDescription>
          ) : null}
          <RadioGroup
            name={field.name}
            value={field.value}
            disabled={formState.isSubmitting}
            aria-labelledby={`${id}-legend`}
            aria-describedby={
              [
                descriptionKey ? `${id}-description` : null,
                fieldState.error ? `${id}-error` : null,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            aria-invalid={!!fieldState.error}
            onValueChange={(value) => {
              field.onChange(value);
              onValueChange?.(String(value));
            }}
          >
            {options.map((option) => {
              const selected = field.value === option.value;
              const helper =
                option.description ??
                (option.descriptionKey
                  ? resolveMessage(appLocale, option.descriptionKey)
                  : undefined);
              return (
                <div
                  key={option.value}
                  className={cn(
                    "rounded-lg border border-border bg-card p-3 transition-colors",
                    selected && "border-primary/40 bg-primary/5",
                    option.disabled && "opacity-60",
                  )}
                >
                  <label className="flex cursor-pointer items-start gap-3 has-data-disabled:cursor-not-allowed">
                    <RadioGroupItem
                      value={option.value}
                      id={`${id}-${option.value}`}
                      disabled={option.disabled}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className="block text-sm font-medium">
                        {resolveMessage(appLocale, option.labelKey)}
                      </span>
                      {helper ? (
                        <span className="block text-sm text-muted-foreground">
                          {helper}
                        </span>
                      ) : null}
                    </span>
                  </label>
                  {selected && option.content ? (
                    <div className="mt-3 pl-7">{option.content}</div>
                  ) : null}
                </div>
              );
            })}
          </RadioGroup>
          {fieldState.error?.message ? (
            <FieldError id={`${id}-error`}>
              {resolveMessage(appLocale, fieldState.error.message as MessageKey)}
            </FieldError>
          ) : null}
        </Field>
      )}
    />
  );
}
