"use client";
import Link from "next/link";
import { useState } from "react";
import type { AiConfigurationWrite } from "@lcsp/contracts/shared";
import {
  useAdminAiConfiguration,
  useSaveAdminAiConfiguration,
} from "@/lib/api/admin-ai-queries";
import { resolveAppMessage } from "@/lib/i18n";
import { ActionButton } from "@/components/molecules/action-button";
import { LoadingText } from "@/components/atoms/loading-text";
import { EyeIcon, RefreshCwIcon } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { AdminPageHeader } from "../molecules/admin-page-header";
import { AdminAiConfigurationForm } from "./admin-ai-configuration-form";

// Page orchestration owns only safe query data and a boolean acknowledgement; provider keys remain in the form lifecycle.
export function AdminAiConfigurationPage() {
  const query = useAdminAiConfiguration();
  const save = useSaveAdminAiConfiguration();
  const [saved, setSaved] = useState(false);
  /**
   * Business purpose: Preserve a successful save acknowledgement across the versioned form remount.
   * Business rules: Only server-confirmed saves display success; no submitted secret is retained in page state.
   * Execution flow: 1. Clear stale notice. 2. Await the existing mutation. 3. Record acknowledgement outside the keyed form.
   * Failure cases: Errors propagate to the form and never show a false success state.
   * Side effects: Persists through the existing hook and updates only a boolean notice.
   */
  async function saveConfiguration(input: AiConfigurationWrite) {
    setSaved(false);
    const result = await save.mutateAsync(input);
    setSaved(true);
    return result;
  }
  return (
    <div
      className="min-w-0 space-y-6"
      data-testid="admin-ai-configuration-page"
    >
      <AdminPageHeader
        className="items-start gap-4 [&>div]:max-w-full [&_h1]:text-2xl [&_h1]:tracking-tight [&_p]:max-w-2xl"
        title={resolveAppMessage("pages.admin.aiConfiguration.title")}
        description={resolveAppMessage(
          "pages.admin.aiConfiguration.description",
        )}
        actionSlot={
          <div className="flex flex-wrap gap-2">
            <ActionButton
              icon={EyeIcon}
              className="min-h-11 max-w-full whitespace-normal rounded-md sm:min-h-9"
              variant="outline"
              nativeButton={false}
              render={<Link href="/admin/pricing" />}
            >
              {resolveAppMessage("pages.admin.aiConfiguration.prices")}
            </ActionButton>
            <ActionButton
              icon={RefreshCwIcon}
              busy={query.isFetching}
              busyLabel={resolveAppMessage("pages.admin.actions.refreshing")}
              className="min-h-11 rounded-md sm:min-h-9"
              type="button"
              variant="outline"
              disabled={query.isFetching || save.isPending}
              onClick={() => void query.refetch()}
            >
              {resolveAppMessage("pages.admin.aiConfiguration.reload")}
            </ActionButton>
          </div>
        }
      />
      {query.isLoading ? (
        <div
          role="status"
          aria-label={resolveAppMessage("pages.admin.aiConfiguration.loading")}
          className="space-y-4"
        >
          <p className="text-sm text-muted-foreground">
            <LoadingText
              text={resolveAppMessage("pages.admin.aiConfiguration.loading")}
            />
          </p>
          <Skeleton className="h-11 w-full rounded-md" />
          <Skeleton className="h-96 w-full rounded-lg" />
        </div>
      ) : null}
      {query.isError ? (
        <Alert variant="destructive">
          <AlertTitle>
            {resolveAppMessage(
              "pages.admin.aiConfiguration.settingsUi.loadError",
            )}
          </AlertTitle>
          <AlertDescription>
            {resolveAppMessage(
              "pages.admin.aiConfiguration.settingsUi.loadErrorHint",
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      {saved ? (
        <p
          role="status"
          className="rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground"
        >
          {resolveAppMessage("pages.admin.aiConfiguration.saved")}
        </p>
      ) : null}
      {query.data && !query.isError ? (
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
