"use client";
import type { FieldPath } from "react-hook-form";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
} from "@/components/ui/dialog";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminAiField } from "./admin-ai-fields";
import { ActionButton } from "@/components/molecules/action-button";
import { HashIcon } from "lucide-react";

/**
 * Business purpose: Explain and edit an internal configuration reference without moving the surrounding settings form.
 * Business rules: The identifier remains in the shared RHF form; opening or closing this dialog does not save or regenerate it.
 * Execution flow: 1. Open a labelled modal. 2. Explain internal versus provider identity. 3. Edit the existing form field. 4. Close without persistence.
 * Failure cases: Broken references remain rejected by the existing complete-configuration validation when saving.
 * Side effects: Local form edits only; no API request, provider call or automatic reference rewrite.
 */
export function AdminAiIdentifierDialog({
  name,
}: {
  name: FieldPath<AiConfigurationWrite>;
}) {
  // A portal removes the variable-height editor from the toggle row; RHF context still retains edits when it closes.
  return (
    <Dialog>
      <DialogTrigger
        render={
          <ActionButton
            icon={HashIcon}
            type="button"
            variant="outline"
            className="max-w-full whitespace-normal"
          />
        }
      >
        {resolveAppMessage("pages.admin.aiConfiguration.settingsUi.identifier")}
      </DialogTrigger>
      <DialogContent
        className="rounded-lg motion-reduce:transition-none sm:max-w-lg [&_[data-slot=dialog-close]]:size-11"
        closeLabel={resolveAppMessage(
          "pages.admin.aiConfiguration.closeIdentifier",
        )}
      >
        <DialogHeader className="bg-card">
          <div className="space-y-2">
            <DialogTitle className="text-lg">
              {resolveAppMessage(
                "pages.admin.aiConfiguration.settingsUi.identifier",
              )}
            </DialogTitle>
            <DialogDescription>
              {resolveAppMessage("pages.admin.aiConfiguration.identifierHint")}
            </DialogDescription>
          </div>
        </DialogHeader>
        <DialogBody>
          <AdminAiField name={name} label="id" />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
