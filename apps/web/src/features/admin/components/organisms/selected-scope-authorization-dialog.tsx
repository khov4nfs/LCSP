"use client";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { LoadingText } from "@/components/atoms/loading-text";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  useRuleScopeAuthorizations,
  useScopeAuthorization,
} from "@/lib/api/legal-rule-catalog-queries";
import { useState } from "react";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

// Map persisted historical scope authorization enums to localized labels with safe fallback.
function formatCatalogEnum(namespace: string, value: string): string {
  const key = `pages.legalRuleCatalog.${namespace}.${value}` as MessageKey;
  const resolved = resolveAppMessage(key);
  return resolved === key ? value : resolved;
}

/**
 * Business purpose: Provide a strictly read-only historical inspector for legacy or escalated SelectedRuleScopeAuthorization audit records stored on a Legal Rule.
 *
 * Business rules:
 * - LCSP-424 fixes canonical business scope to `DEVELOPMENT_ONLY` and retires routine standalone Scope Review submit, approve, and revoke workflows.
 * - Any persisted historical `SelectedRuleScopeAuthorization` records and their pinned legal citations, classifications, and decision digest remain inspectable for audit traceability.
 *
 * Execution flow:
 * 1. Load authorization summaries for the catalog rule via `useRuleScopeAuthorizations`.
 * 2. When records exist, load the selected revision detail via `useScopeAuthorization`.
 * 3. Render read-only audit metadata, citations, requirements, decisions, and criteria alongside the LCSP-424 canonical notice.
 *
 * Failure cases:
 * - Query failures display the canonical localized alert without mutating server records.
 * - Rules with no historical authorization record render a clear read-only empty state.
 *
 * Side effects:
 * - Strictly read-only HTTP queries; never dispatches submit, approve, or revoke mutations.
 */
export function HistoricalScopeAuthorizationInspector({
  catalogId,
  ruleId,
  initialScopeKey = "",
}: {
  catalogId: string;
  ruleId: string;
  initialScopeKey?: string;
}) {
  const [activeKey, setActiveKey] = useState(
    /^[a-f0-9]{64}$/.test(initialScopeKey) ? initialScopeKey : "",
  );
  const list = useRuleScopeAuthorizations(catalogId, ruleId);
  const effectiveKey =
    activeKey || list.data?.authorizations[0]?.scopeKey || "";
  const detail = useScopeAuthorization(catalogId, effectiveKey);

  return (
    <div className="space-y-4">
      <Alert>
        <AlertDescription>
          {t("resultHistoricalScopeReadonlyNote")}
        </AlertDescription>
      </Alert>

      {list.isPending ? (
        <p className="text-sm text-muted-foreground" role="status">
          <LoadingText text={t("loading")} />
        </p>
      ) : list.data?.authorizations.length ? (
        list.data.authorizations.length > 1 ? (
          <div className="space-y-1">
            <Label>{t("scopeAuthRevisionLabel")}</Label>
            <Select
              value={effectiveKey}
              onValueChange={(value) => setActiveKey(value ?? "")}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {list.data.authorizations.map((item) => (
                  <SelectItem key={item.scopeKey} value={item.scopeKey}>
                    {`${formatCatalogEnum("scopeAuthStates", item.state)} · ${t("revision")} ${item.revision}`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("resultNoHistoricalScopeRecord")}
        </p>
      )}

      {detail.data ? (
        <div className="space-y-3 rounded-md border p-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <span className="font-medium">{t("scopeAuthStateLabel")}:</span>{" "}
              {formatCatalogEnum("scopeAuthStates", detail.data.state)}
            </div>
            <div>
              <span className="font-medium">
                {t("scopeAuthRevisionLabel")}:
              </span>{" "}
              {detail.data.revision}
            </div>
            <div>
              <span className="font-medium">{t("scopeAuthAuthorLabel")}:</span>{" "}
              {detail.data.submittedBy}
            </div>
            {detail.data.approvedBy ? (
              <div>
                <span className="font-medium">
                  {t("scopeAuthReviewerLabel")}:
                </span>{" "}
                {detail.data.approvedBy}
              </div>
            ) : null}
            <div className="sm:col-span-2">
              <span className="font-medium">{t("scopeAuthDigestLabel")}:</span>{" "}
              <code className="break-all text-xs">
                {detail.data.decisionDigest}
              </code>
            </div>
          </div>

          <div className="space-y-2 border-t pt-3">
            <h4 className="font-semibold">{t("scopeAuthCitationsTitle")}</h4>
            {detail.data.citations.map((citation) => (
              <div
                key={citation.chunkId}
                className="space-y-1 rounded border bg-muted/40 p-2 text-xs"
              >
                <div className="font-medium">
                  {citation.documentId} · {citation.locator}
                </div>
                <p className="whitespace-pre-wrap">{citation.content}</p>
              </div>
            ))}
          </div>

          <div className="space-y-2 border-t pt-3">
            <h4 className="font-semibold">{t("scopeAuthRequirementsTitle")}</h4>
            {detail.data.output.legalRequirements.map((req) => (
              <div
                key={req.legalRequirementId}
                className="space-y-1 rounded border p-2 text-xs"
              >
                <div className="font-medium">{req.title}</div>
                <p>{req.proposition}</p>
                {req.operativePropositions?.map((op, idx) => (
                  <div key={idx} className="text-muted-foreground">
                    {t("scopeAuthActorLabel")}: {op.actor} ·{" "}
                    {t("scopeAuthModalityLabel")}:{" "}
                    {formatCatalogEnum("scopeAuthModalities", op.modality)} ·{" "}
                    {t("scopeAuthActionLabel")}: {op.action}
                  </div>
                ))}
                {req.applicabilityConditions.length > 0 ? (
                  <div>
                    <span className="font-medium">{t("conditions")}:</span>{" "}
                    {req.applicabilityConditions.join("; ")}
                  </div>
                ) : null}
                {req.exceptions.length > 0 ? (
                  <div>
                    <span className="font-medium">{t("exceptions")}:</span>{" "}
                    {req.exceptions.join("; ")}
                  </div>
                ) : null}
              </div>
            ))}
          </div>

          <div className="space-y-2 border-t pt-3">
            <h4 className="font-semibold">{t("scopeAuthDecisionsTitle")}</h4>
            {detail.data.decisions.map((decision) => (
              <div
                key={decision.legalRequirementId}
                className="space-y-1 rounded border p-2 text-xs"
              >
                <div>
                  <span className="font-medium">
                    {t("scopeAuthStageLabel")}:
                  </span>{" "}
                  {formatCatalogEnum("scopeAuthStages", decision.stage)}
                </div>
                {decision.technicalDeliverable ? (
                  <div>
                    <span className="font-medium">
                      {t("scopeAuthDeliverableLabel")}:
                    </span>{" "}
                    {decision.technicalDeliverable}
                  </div>
                ) : null}
                <div>
                  <span className="font-medium">
                    {t("scopeAuthRationaleLabel")}:
                  </span>{" "}
                  {decision.rationale}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {list.isError || detail.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{t("scopeAuthError")}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * Business purpose: Compatibility dialog wrapper presenting read-only historical SelectedRuleScopeAuthorization audit records without standalone workflow triggers.
 *
 * Business rules:
 * - Strictly read-only per LCSP-424; renders no submit, approve, or revoke controls.
 *
 * Execution flow:
 * 1. Wrap `HistoricalScopeAuthorizationInspector` in a standard scrollable `<Dialog>`.
 *
 * Failure cases:
 * - Delegates error rendering cleanly to `HistoricalScopeAuthorizationInspector`.
 *
 * Side effects:
 * - Strictly read-only queries.
 */
export function SelectedScopeAuthorizationDialog({
  open,
  onOpenChange,
  catalogId,
  ruleId,
  initialScopeKey = "",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogId: string;
  catalogRevision?: number;
  ruleId: string;
  initialScopeKey?: string;
  onRegenerated?: (batchId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-dvh max-w-4xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("scopeAuthTitle")}</DialogTitle>
          <DialogDescription>{t("scopeAuthDescription")}</DialogDescription>
        </DialogHeader>
        <HistoricalScopeAuthorizationInspector
          catalogId={catalogId}
          ruleId={ruleId}
          initialScopeKey={initialScopeKey}
        />
      </DialogContent>
    </Dialog>
  );
}
