"use client";
import Link from "next/link";
import { useState } from "react";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import {
  useAdminAiConfiguration,
  useSaveAdminAiConfiguration,
} from "@/lib/api/admin-ai-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { AdminAiConfigurationForm } from "./admin-ai-configuration-form";
// This page composes the versioned form; it never stores provider keys outside the form mutation lifecycle.
export function AdminAiConfigurationPage() {
  const query = useAdminAiConfiguration();
  const save = useSaveAdminAiConfiguration();
  const [saved,setSaved]=useState(false);
  /**
   * Business purpose: Keep the save acknowledgement visible when the versioned form is replaced.
   * Business rules:
   * - Only a successful server acknowledgement shows success; key data remains owned by the form/mutation cleanup.
   * Execution flow:
   * 1. Clear old notice. 2. Save through the mutation. 3. Record success outside the keyed form.
   * Failure cases:
   * - Failed saves propagate to the form without displaying success.
   * Side effects:
   * - Persists settings through the existing hook and updates only a boolean page notice.
   */
  async function saveConfiguration(input:AiConfigurationWrite){
    // The query's new version remounts the form, so acknowledgement must belong to the stable page container.
    setSaved(false);const result=await save.mutateAsync(input);setSaved(true);return result;
  }
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">
        {resolveAppMessage("pages.admin.aiConfiguration.title")}
      </h1>
      <p>{resolveAppMessage("pages.admin.aiConfiguration.description")}</p>
      <Link href="/admin/pricing" className="text-primary underline">
        {resolveAppMessage("pages.admin.aiConfiguration.prices")}
      </Link>
      {query.isLoading ? (
        <p>{resolveAppMessage("pages.admin.aiConfiguration.loading")}</p>
      ) : null}
      {query.isError ? (
        <p role="alert">
          {resolveAppMessage("pages.admin.aiConfiguration.error")}
        </p>
      ) : null}
      <Button variant="outline" onClick={() => void query.refetch()}>
        {resolveAppMessage("pages.admin.aiConfiguration.reload")}
      </Button>
      {saved ? <p role="status">{resolveAppMessage("pages.admin.aiConfiguration.saved")}</p> : null}
      {query.data ? (
        <AdminAiConfigurationForm
          key={query.data.version}
          initial={query.data}
          onSave={saveConfiguration}
          pending={save.isPending}
        />
      ) : null}
    </div>
  );
}
