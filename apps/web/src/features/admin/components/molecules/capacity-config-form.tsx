"use client";

import type { MessageKey } from "@lcsp/i18n";
import { useFormContext } from "react-hook-form";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import type { CapacityFormInput } from "../../schemas/admin-capacity.schema";
import type { CapacityBounds } from "../../types/admin-capacity.types";

type CapacityConfigFormProps = CapacityBounds & {
  /** Runs after the fields validate; the container owns the step transition. */
  onReview: (values: CapacityFormInput) => void;
};

/**
 * Business purpose: Collect the proposed capacity and the operator's reason, validated against the live policy limits.
 * Business rules:
 * - Fields bind to the container's react-hook-form context; invalid or unchanged values cannot proceed to review, and nothing is saved here.
 * Execution flow:
 * 1. Render capacity and reason fields with range hints. 2. On submit, validate and hand values to onReview.
 * Failure cases:
 * - Violations render localized field errors and block review.
 * Side effects:
 * - None until the container confirms; this form never calls the API.
 */
export function CapacityConfigForm({
  minimum,
  maximum,
  onReview,
}: CapacityConfigFormProps) {
  const { register, handleSubmit, formState } =
    useFormContext<CapacityFormInput>();
  const { errors } = formState;
  const t = (key: string) => resolveAppMessage(key as MessageKey);
  return (
    <form
      noValidate
      onSubmit={handleSubmit(onReview)}
      data-component="CapacityConfigForm"
    >
      <FieldGroup>
        <Field data-invalid={Boolean(errors.capacity)}>
          <FieldLabel htmlFor="capacity-new-value">
            {t("pages.admin.capacity.config.capacityLabel")}
          </FieldLabel>
          <Input
            {...register("capacity")}
            id="capacity-new-value"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className="max-w-40"
            aria-invalid={Boolean(errors.capacity)}
            aria-describedby="capacity-new-value-hint capacity-new-value-error"
          />
          <FieldDescription id="capacity-new-value-hint">
            {formatAppMessage("pages.admin.capacity.config.capacityHint", {
              minimum: minimum.toLocaleString(appLocale),
              maximum: maximum.toLocaleString(appLocale),
            })}
          </FieldDescription>
          {errors.capacity?.message ? (
            <FieldError id="capacity-new-value-error">
              {t(errors.capacity.message)}
            </FieldError>
          ) : null}
        </Field>
        <Field data-invalid={Boolean(errors.reason)}>
          <FieldLabel htmlFor="capacity-change-reason">
            {t("pages.admin.capacity.config.reasonLabel")}
          </FieldLabel>
          <Textarea
            {...register("reason")}
            id="capacity-change-reason"
            rows={3}
            aria-invalid={Boolean(errors.reason)}
            aria-describedby="capacity-change-reason-hint capacity-change-reason-error"
          />
          <FieldDescription id="capacity-change-reason-hint">
            {t("pages.admin.capacity.config.reasonHint")}
          </FieldDescription>
          {errors.reason?.message ? (
            <FieldError id="capacity-change-reason-error">
              {t(errors.reason.message)}
            </FieldError>
          ) : null}
        </Field>
        <div>
          <Button type="submit">
            {t("pages.admin.capacity.config.review")}
          </Button>
        </div>
      </FieldGroup>
    </form>
  );
}
