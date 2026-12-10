"use client";

import { useEffect } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, FormProvider, useForm, useWatch } from "react-hook-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { useCarryForwardPreparedRules } from "@/lib/api/legal-rule-catalog-queries";
import {
  buildCarryForwardRequest,
  carryForwardFormSchema,
  type CarryForwardFormValues,
} from "../../schemas/carry-forward-form.schema";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { CarryForwardReportSummary } from "../molecules/carry-forward-report-summary";

/**
 * Business purpose: Let an Admin bring the unchanged prepared rules of an earlier catalog onto this draft catalog, after checking exactly what would be carried.
 *
 * Business rules:
 * - Nothing is recorded by a check; a real run is a separate, explicit action.
 * - Carried rules need fresh approval for this source, so the Admin may confirm them personally with a reason; without that confirmation the server asks for an independent approval and the run fails visibly.
 * - A result shown for one choice of catalog or confirmation is cleared as soon as the choice changes, so a stale preview is never read as current.
 * - The dialog cannot be closed while a request is in flight.
 *
 * Execution flow:
 * 1. The Admin chooses the earlier catalog and, optionally, confirms the unchanged rules with a reason.
 * 2. Check sends a dry run; Carry forward sends a real run; both use the same validated form values.
 * 3. The report shows what was carried and which rules still need preparation.
 *
 * Failure cases:
 * - An invalid form shows its field message; a server refusal shows one failure message and keeps the Admin's choices.
 *
 * Side effects:
 * - A real run records carried result revisions on this catalog; it never publishes a Rule Set and runs no model.
 */
export function LegalRuleCarryForwardPanel({
  catalogId,
  baseOptions,
  onClose,
  onBusyChange,
}: {
  catalogId: string;
  /** Catalogs the rules can be carried from, labelled for display. */
  baseOptions: ReadonlyArray<{ value: string; label: string }>;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const form = useForm<CarryForwardFormValues>({
    resolver: zodResolver(carryForwardFormSchema),
    defaultValues: { baseCatalogVersionId: "", confirm: false, reason: "" },
  });
  const carry = useCarryForwardPreparedRules(catalogId);
  const { reset } = carry;
  const base = useWatch({
    control: form.control,
    name: "baseCatalogVersionId",
  });
  const confirm = useWatch({ control: form.control, name: "confirm" });
  const busy = carry.isPending;

  useEffect(() => onBusyChange?.(busy), [busy, onBusyChange]);
  // A report belongs to the choices it was made with; changing them makes it stale.
  useEffect(() => reset(), [base, confirm, reset]);

  const submit = (dryRun: boolean) =>
    form.handleSubmit((values) =>
      carry
        .mutateAsync(buildCarryForwardRequest(values, dryRun))
        .catch(() => undefined),
    )();

  return (
    <FormProvider {...form}>
      <form
        className="grid gap-4 p-1"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(true);
        }}
        noValidate
      >
        <p className="text-sm text-muted-foreground">
          {t("carryForward.description")}
        </p>

        {baseOptions.length === 0 ? (
          <Alert>
            <AlertDescription>{t("carryForward.noBase")}</AlertDescription>
          </Alert>
        ) : (
          <Controller
            control={form.control}
            name="baseCatalogVersionId"
            render={({ field, fieldState }) => (
              <Field data-invalid={!!fieldState.error}>
                <FieldLabel htmlFor="carry-forward-base">
                  {t("carryForward.baseLabel")}
                </FieldLabel>
                <Select
                  items={baseOptions}
                  value={field.value || null}
                  disabled={busy}
                  onValueChange={(value) => field.onChange(value ?? "")}
                >
                  <SelectTrigger
                    id="carry-forward-base"
                    className="w-full"
                    aria-invalid={!!fieldState.error}
                    aria-describedby={
                      fieldState.error ? "carry-forward-base-error" : undefined
                    }
                  >
                    <SelectValue
                      placeholder={t("carryForward.basePlaceholder")}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {baseOptions.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldState.error?.message ? (
                  <FieldError id="carry-forward-base-error">
                    {t(fieldState.error.message)}
                  </FieldError>
                ) : null}
              </Field>
            )}
          />
        )}

        <Controller
          control={form.control}
          name="confirm"
          render={({ field }) => (
            <Field>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="carry-forward-confirm"
                  checked={field.value}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    field.onChange(checked === true)
                  }
                  aria-describedby="carry-forward-confirm-help"
                />
                <FieldLabel htmlFor="carry-forward-confirm">
                  {t("carryForward.confirmLabel")}
                </FieldLabel>
              </div>
              <FieldDescription id="carry-forward-confirm-help">
                {t("carryForward.confirmHelp")}
              </FieldDescription>
            </Field>
          )}
        />

        {confirm ? (
          <Controller
            control={form.control}
            name="reason"
            render={({ field, fieldState }) => (
              <Field data-invalid={!!fieldState.error}>
                <FieldLabel htmlFor="carry-forward-reason">
                  {t("carryForward.reasonLabel")}
                </FieldLabel>
                <Textarea
                  {...field}
                  id="carry-forward-reason"
                  disabled={busy}
                  aria-invalid={!!fieldState.error}
                  aria-describedby={
                    fieldState.error ? "carry-forward-reason-error" : undefined
                  }
                />
                {fieldState.error?.message ? (
                  <FieldError id="carry-forward-reason-error">
                    {t(fieldState.error.message)}
                  </FieldError>
                ) : null}
              </Field>
            )}
          />
        ) : null}

        {carry.isError ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{t("carryForward.failure")}</AlertDescription>
          </Alert>
        ) : null}

        {carry.data ? (
          <div className="grid gap-3">
            <Alert>
              <AlertDescription>
                {carry.data.dryRun
                  ? t("carryForward.previewNotice")
                  : t("carryForward.doneNotice")}
              </AlertDescription>
            </Alert>
            <CarryForwardReportSummary report={carry.data} />
          </div>
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={onClose}
          >
            {t("carryForward.close")}
          </Button>
          <Button
            type="submit"
            variant="outline"
            disabled={busy || baseOptions.length === 0}
          >
            {busy ? t("carryForward.checking") : t("carryForward.check")}
          </Button>
          <Button
            type="button"
            disabled={busy || baseOptions.length === 0}
            onClick={() => void submit(false)}
          >
            {busy ? t("carryForward.running") : t("carryForward.run")}
            {busy ? (
              <Spinner data-icon="inline-end" aria-hidden="true" />
            ) : null}
          </Button>
        </DialogFooter>
      </form>
    </FormProvider>
  );
}
