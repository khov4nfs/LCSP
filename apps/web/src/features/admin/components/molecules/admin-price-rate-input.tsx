"use client";
import { useId } from "react";
import { useFormContext } from "react-hook-form";
import type { MessageKey } from "@lcsp/i18n";
import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";
import type { AdminModelPriceFormData } from "../../schemas/admin-model-price-form.schema";
import type { AdminPriceRateInputProps } from "../../types/admin-pricing.types";
// Stable labels and separate validation text keep every rate field accessible before and after validation.
export function AdminPriceRateInput({ field }: AdminPriceRateInputProps) {
  const id = useId();
  const {
    register,
    formState: { errors },
  } = useFormContext<AdminModelPriceFormData>();
  return (
    <div className="grid min-w-0 gap-1.5 text-sm font-medium">
      <label htmlFor={id}>
        {resolveAppMessage(
          `pages.admin.aiConfiguration.${field.label}` as MessageKey,
        )}
      </label>
      <Input
        id={id}
        inputMode="decimal"
        className="h-11 rounded-md border-muted-foreground bg-background tabular-nums sm:h-10"
        aria-invalid={Boolean(errors[field.name])}
        aria-describedby={errors[field.name] ? `${id}-error` : undefined}
        {...register(field.name)}
      />
      {errors[field.name] ? (
        <span
          id={`${id}-error`}
          role="alert"
          className="text-sm font-normal text-destructive"
        >
          {resolveAppMessage("pages.admin.aiConfiguration.amountError")}
        </span>
      ) : null}
    </div>
  );
}
