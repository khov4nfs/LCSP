"use client";
import { useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { aiConnectionCheckRequestSchema, type AiConfigurationWrite } from "@lcsp/contracts/shared";
import { CableIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { useCheckAdminAiConnectionDraft } from "@/lib/api/admin-ai-queries";
import { resolveAppMessage } from "@/lib/i18n";

// Results belong to the exact draft checked; editing credentials invalidates any prior response.
export function AdminAiConnectionCheck({ index }: { index: number }) {
  const { control, watch } = useFormContext<AiConfigurationWrite>();
  const connection = useWatch({ control, name: `connections.${index}` });
  const check = useCheckAdminAiConnectionDraft();
  const generation = useRef(0);
  const [result, setResult] = useState<boolean | null>(null);
  useEffect(() => {
    // Subscribe to user edits so old authentication results cannot survive credential changes.
    const subscription = watch((_values, { name }) => {
      if (!name || name.startsWith(`connections.${index}.`)) {
        generation.current += 1;
        setResult(null);
      }
    });
    return () => subscription.unsubscribe();
  }, [watch, index]);
  /**
   * Business purpose: Authenticate the current connection draft before saving it.
   * Business rules:
   * - Never save settings or display a response for credentials edited during the request.
   * Execution flow: 1. Validate connection fields. 2. Check through BFF. 3. Display safe status.
   * Failure cases:
   * - Invalid input or rejected authentication displays failure without changing configuration.
   * Side effects:
   * - One explicit connection check; secret mutation state is cleared after completion.
   */
  async function verify() {
    const parsed = aiConnectionCheckRequestSchema.safeParse({ id: connection?.id,
      baseUrl: connection?.baseUrl, protocol: connection?.protocol, apiKey: connection?.apiKey });
    if (!parsed.success) { setResult(false); return; }
    const current = generation.current;
    try {
      const response = await check.mutateAsync(parsed.data);
      if (generation.current === current) setResult(response.connected);
    } catch { if (generation.current === current) setResult(false); }
  }
  return <div className="space-y-2">
    <p className="text-xs text-muted-foreground">{resolveAppMessage("pages.admin.aiConfiguration.draftCheckHint")}</p>
    <ActionButton className="max-w-full whitespace-normal" type="button" variant="outline" icon={CableIcon} busy={check.isPending}
      disabled={check.isPending} complete={result === true} onClick={() => void verify()}
      busyLabel={resolveAppMessage("pages.admin.actions.checking")}>
      {resolveAppMessage("pages.admin.aiConfiguration.check")}
    </ActionButton>
    {result !== null ? <p role="status" className="text-sm">{resolveAppMessage(result ? "pages.admin.aiConfiguration.checkOk" : "pages.admin.aiConfiguration.checkFailed")}</p> : null}
  </div>;
}
