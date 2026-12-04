"use client";
import { useFormContext } from "react-hook-form";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import { SaveIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { resolveAppMessage } from "@/lib/i18n";

// One visible save action uses the same form context as all tasks; no separate save/update state is invented.
export function AdminAiSaveBar({
  pending,
  saved,
  failed,
}: {
  pending: boolean;
  saved: boolean;
  failed: boolean;
}) {
  const { formState } = useFormContext<AiConfigurationWrite>();
  return (
    <div
      data-testid="ai-save-bar"
      className="space-y-3 border-b border-border pb-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <p className="text-sm text-muted-foreground">
            {resolveAppMessage(
              "pages.admin.aiConfiguration.settingsUi.saveHint",
            )}
          </p>
          {formState.isDirty ? (
            <p
              data-testid="ai-unsaved-notice"
              className="text-sm font-medium text-foreground"
            >
              {resolveAppMessage("pages.admin.actions.unsaved")}
            </p>
          ) : null}
        </div>
        <AdminAiSaveButton pending={pending} saved={saved} />
      </div>
      {Object.keys(formState.errors).length ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveAppMessage("pages.admin.aiConfiguration.validation")}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveAppMessage("pages.admin.aiConfiguration.error")}
        </p>
      ) : null}
      {saved && !formState.isDirty ? (
        <p role="status" className="text-sm text-foreground">
          {resolveAppMessage("pages.admin.aiConfiguration.saved")}
        </p>
      ) : null}
    </div>
  );
}

// Inline actions submit the same complete form, so edits are never saved as partial configurations.
export function AdminAiSaveButton({
  pending,
  saved,
  formId,
}: {
  pending: boolean;
  saved: boolean;
  formId?: string;
}) {
  const { formState } = useFormContext<AiConfigurationWrite>();
  return (
    <ActionButton
      className="max-w-full whitespace-normal"
      icon={SaveIcon}
      busy={pending}
      complete={saved && !formState.isDirty}
      busyLabel={resolveAppMessage("pages.admin.actions.saving")}
      form={formId}
      type="submit"
    >
      {resolveAppMessage("pages.admin.aiConfiguration.save")}
    </ActionButton>
  );
}
