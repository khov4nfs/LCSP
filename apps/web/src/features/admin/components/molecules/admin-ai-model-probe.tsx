"use client";
import { useFormContext } from "react-hook-form";
import { PlayIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { useCheckAdminAiModel } from "@/lib/api/admin-ai-queries";
import { resolveAppMessage } from "@/lib/i18n";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import type { AdminAiModelProbeProps } from "../../types/admin-ai-model-probe.types";
/**
 * Business purpose: Let Admin explicitly verify generation from the saved model/key.
 * Business rules: Dirty, unsaved, disabled or saving configuration cannot be probed; responses describe actual generation rather than key discovery.
 * Execution flow: 1. Explain provider cost. 2. Dispatch on explicit click. 3. Show pending, result and latency.
 * Failure cases: Failed or empty provider responses show failure, never a success checkmark.
 * Side effects: Explicit click triggers one potentially billable provider call; no automatic probe or retry.
 */
export function AdminAiModelProbe({ id, disabled }: AdminAiModelProbeProps) {
  const { formState } = useFormContext<AiConfigurationWrite>();
  const probe = useCheckAdminAiModel();
  const blocked = disabled || formState.isDirty;
  return (
    <div className="min-w-0 space-y-2">
      <ActionButton
        icon={PlayIcon}
        variant="outline"
        disabled={blocked}
        busy={probe.isPending}
        complete={!blocked && probe.data?.connected}
        busyLabel={resolveAppMessage("pages.admin.actions.checking")}
        onClick={() => probe.mutate(id)}
      >
        {resolveAppMessage("pages.admin.aiConfiguration.probe")}
      </ActionButton>
      <p className="max-w-xl text-xs text-muted-foreground">
        {resolveAppMessage(
          formState.isDirty
            ? "pages.admin.aiConfiguration.probeSave"
            : "pages.admin.aiConfiguration.probeHint",
        )}
      </p>
      {!blocked && probe.data ? (
        <p
          role={probe.data.connected ? "status" : "alert"}
          className={
            probe.data.connected
              ? "text-sm text-foreground"
              : "text-sm text-destructive"
          }
        >
          {resolveAppMessage(
            probe.data.connected
              ? "pages.admin.aiConfiguration.probeOk"
              : "pages.admin.aiConfiguration.probeFailed",
          )}{" "}
          · {probe.data.latencyMs} ms
          {probe.data.status !== null ? ` · HTTP ${probe.data.status}` : ""}
        </p>
      ) : null}
      {probe.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveAppMessage("pages.admin.aiConfiguration.probeFailed")}
        </p>
      ) : null}
    </div>
  );
}
