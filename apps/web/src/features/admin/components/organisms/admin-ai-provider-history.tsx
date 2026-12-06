"use client";
import { useState } from "react";
import {
  AI_PROVIDER_TYPES,
  AI_PROVIDER_EVIDENCE_STATES,
  AI_PROVIDER_REQUEST_STATES,
  type AiProviderEvidence,
} from "@lcsp/contracts/shared";
import { useAdminAiConfiguration } from "@/lib/api/admin-ai-queries";
import {
  useAdminAiProviderHistory,
  useRecordAdminAiProviderEvidence,
} from "@/lib/api/admin-ai-provider-queries";
import { CopyTextButton } from "@/components/atoms/copy-text-button";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";
import type { MessageKey } from "@lcsp/i18n";
import { AI_SETTINGS_CONTROL_CLASS } from "../../config/admin-ai-configuration.config";

/**
 * Business purpose: Help Admin inspect provider history and explicitly review one request before filling settlement usage.
 * Business rules:
 * - Provider-key history is never presented as assessment history; unverified attribution requires explicit acknowledgement.
 * Execution flow:
 * 1. Choose a saved connection and page. 2. Record one request. 3. Review its identity. 4. Explicitly apply evidence.
 * Failure cases:
 * - Missing/failed/incomplete requests cannot fill usage; changing connection/page clears the selection.
 * Side effects:
 * - Provider metadata reads and minimal audit evidence selection; no financial confirmation.
 */
export function AdminAiProviderHistory({
  caseId,
  onApply,
}: {
  caseId: string;
  onApply?: (evidence: AiProviderEvidence) => void;
}) {
  const configuration = useAdminAiConfiguration();
  const [id, setId] = useState("");
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<AiProviderEvidence | null>(null);
  const [ack, setAck] = useState(false);
  const history = useAdminAiProviderHistory(id, caseId, page);
  const record = useRecordAdminAiProviderEvidence(id);
  const t = (key: string) =>
    resolveAppMessage(`pages.admin.aiConfiguration.${key}` as MessageKey);
  const connections =
    configuration.data?.connections.filter(
      (c) => c.enabled && c.providerType === AI_PROVIDER_TYPES.teamSoclo,
    ) ?? [];
  /**
   * Business purpose: Preserve an explicitly selected request and show its actual attribution status.
   * Business rules:
   * - Server re-fetches the exact row; browser-provided token counts never become recorded evidence.
   * Execution flow:
   * 1. Record selected identity, then reveal its returned evidence for review.
   * Failure cases:
   * - A rejected selection stays unselected and exposes the translated error.
   * Side effects:
   * - One protected evidence record request; no wallet change.
   */
  async function select(requestId: string) {
    setSelection(null);
    setAck(false);
    try {
      const evidence = await record.mutateAsync({ caseId, page, requestId });
      if (evidence.caseId === caseId) setSelection(evidence);
    } catch {
      /* Mutation state owns the error. */
    }
  }
  return (
    <details className="rounded-lg border border-border p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        {t("providerHistory")}
      </summary>
      <div className="mt-4 space-y-4">
        <p className="text-sm text-muted-foreground">
          {t("providerHistoryScope")}
        </p>
        {connections.length ? (
          <label className="grid gap-1.5 text-sm">
            <span>{t("providerHistoryConnection")}</span>
            <select
              className={AI_SETTINGS_CONTROL_CLASS}
              value={id}
              disabled={record.isPending}
              onChange={(event) => {
                setId(event.target.value);
                setPage(1);
                setSelection(null);
                setAck(false);
                record.reset();
              }}
            >
              <option value="">{t("choose")}</option>
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <p className="text-sm">{t("providerHistoryNoSupport")}</p>
        )}
        {history.data ? (
          <div className="space-y-3">
            <div className="divide-y divide-border">
              {history.data.requests.map((request, index) => (
                <div
                  key={`${request.requestId ?? index}`}
                  className="space-y-2 py-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {request.model ?? t("providerUnknown")}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t(
                          request.state === AI_PROVIDER_REQUEST_STATES.succeeded
                            ? "providerRequestSucceeded"
                            : request.state ===
                                AI_PROVIDER_REQUEST_STATES.failed
                              ? "providerRequestFailed"
                              : "providerRequestUnknown",
                        )}
                        {request.durationMs !== null
                          ? ` · ${request.durationMs.toLocaleString()} ms`
                          : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {request.occurredAt
                          ? new Date(request.occurredAt).toLocaleString()
                          : t("providerUnknown")}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={
                        record.isPending ||
                        !request.requestId ||
                        request.state !==
                          AI_PROVIDER_REQUEST_STATES.succeeded ||
                        request.inputTokens === null ||
                        request.outputTokens === null
                      }
                      onClick={() => void select(request.requestId!)}
                    >
                      {t("providerHistoryUse")}
                    </Button>
                  </div>
                  <dl className="grid grid-cols-4 gap-2 text-xs">
                    {[
                      ["providerHistoryInput", request.inputTokens],
                      ["providerHistoryRead", request.cachedInputTokens],
                      ["providerHistoryWrite", request.cacheWriteTokens],
                      ["providerHistoryOutput", request.outputTokens],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-muted-foreground">{t(label!)}</dt>
                        <dd className="mt-1 tabular-nums">
                          {value !== null && value !== undefined
                            ? BigInt(value).toLocaleString()
                            : t("providerUnknown")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
            </div>
            {!history.data.requests.length ? (
              <p className="text-sm">{t("providerHistoryEmpty")}</p>
            ) : null}
            <div className="flex items-center justify-between gap-2 text-xs">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page === 1 || record.isPending}
                onClick={() => {
                  setPage(page - 1);
                  setSelection(null);
                }}
              >
                {t("providerHistoryPrevious")}
              </Button>
              <span>
                {t("providerHistoryPage")} {page} · {t("providerHistoryTotal")}:{" "}
                {history.data.total?.toLocaleString() ?? t("providerUnknown")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  record.isPending ||
                  !history.data.requests.length ||
                  (history.data.total !== null &&
                    page * 10 >= history.data.total)
                }
                onClick={() => {
                  setPage(page + 1);
                  setSelection(null);
                }}
              >
                {t("providerHistoryNext")}
              </Button>
            </div>
          </div>
        ) : null}
        {selection ? (
          <div className="space-y-3 rounded-md bg-muted/40 p-3 text-sm">
            <p className="font-medium">
              {t(
                selection.verification === AI_PROVIDER_EVIDENCE_STATES.verified
                  ? "providerHistoryVerified"
                  : "providerHistoryManual",
              )}
            </p>
            <p className="break-all">
              {t("providerHistoryReference")}: {selection.request.requestId}
            </p>
            <CopyTextButton value={selection.request.requestId??""} copyLabel={t("providerRequestCopy")} copiedLabel={t("providerRequestCopied")} failureLabel={t("providerRequestCopyFailed")}/>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={ack}
                onChange={(event) => setAck(event.target.checked)}
              />
              <span>{t("providerHistoryAck")}</span>
            </label>
            {onApply ? (
              <Button
                type="button"
                disabled={!ack}
                onClick={() => onApply(selection)}
              >
                {t("providerHistoryApply")}
              </Button>
            ) : null}
          </div>
        ) : null}
        {history.isError || record.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {t("providerFailed")}
          </p>
        ) : null}
      </div>
    </details>
  );
}
