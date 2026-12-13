"use client";

import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { Controller, useFormContext, type FieldValues } from "react-hook-form";

import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type {
  FormSelectFieldProps,
  FormSelectOption,
} from "@/components/types/form-select-field.types";
import { appLocale } from "@/lib/locale";

/** Resolve an option's visible text: caller-supplied text wins, otherwise its message key in the active locale. */
function optionLabel(option: FormSelectOption): string {
  return "label" in option
    ? option.label
    : resolveMessage(appLocale, option.labelKey);
}

export function FormSelectField<T extends FieldValues>({
  name,
  id,
  labelKey,
  options,
  placeholderKey,
}: FormSelectFieldProps<T>) {
  const { control, formState } = useFormContext<T>();

  return (
    <Controller
      control={control}
      name={name}
      render={({ field, fieldState }) => (
        <Field data-invalid={!!fieldState.error}>
          <FieldLabel htmlFor={id}>
            {resolveMessage(appLocale, labelKey)}
          </FieldLabel>
          <Select
            name={field.name}
            value={field.value}
            items={options.map((option) => ({
              value: option.value,
              label: optionLabel(option),
            }))}
            onValueChange={field.onChange}
            disabled={formState.isSubmitting}
          >
            <SelectTrigger
              ref={field.ref}
              id={id}
              onBlur={field.onBlur}
              className="w-full"
              aria-invalid={!!fieldState.error}
              aria-describedby={fieldState.error ? `${id}-error` : undefined}
            >
              <SelectValue
                placeholder={
                  placeholderKey
                    ? resolveMessage(appLocale, placeholderKey)
                    : undefined
                }
              />
            </SelectTrigger>
            <SelectContent>
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {optionLabel(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldState.error?.message ? (
            <FieldError id={`${id}-error`}>
              {resolveMessage(
                appLocale,
                fieldState.error.message as MessageKey,
              )}
            </FieldError>
          ) : null}
        </Field>
      )}
    />
  );
}
