"use client";

import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  type AlertView,
} from "@lcsp/contracts/legal-discovery";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { resolveAppMessage } from "@/lib/i18n";

import { ALERT_REASON_MESSAGE_KEYS } from "../../config/legal-discovery.config";
import { effectStateLabel, formatDiscoveryTimestamp } from "../../utils/legal-discovery-display";

const t = resolveAppMessage;

type AlertRowProps = {
  alert: AlertView;
  busy: boolean;
  onAcknowledge: (alert: AlertView) => void;
};

/**
 * Business purpose: Tell an administrator that a document already in the library changed at its official
 * source, and let them mark it as seen.
 *
 * Business rules:
 * - The document is named by its title, never by its technical id; a document that left the library shows a
 *   generic label.
 * - A legal-effect change shows what the library holds and what the source says now as plain words (never an
 *   internal state); a text change says so in words. The row states that nothing in the library was changed.
 *
 * Execution flow:
 * 1. Render the document title, the reason badge and the detail for the reason.
 * 2. Render the notice time and the acknowledge action.
 *
 * Failure cases:
 * - Missing detail fields are simply not shown.
 *
 * Side effects:
 * - None; acknowledging is delegated to the `onAcknowledge` callback.
 */
export function AlertRow({ alert, busy, onAcknowledge }: AlertRowProps) {
  const detail = alert.detail as { libraryState?: unknown; observedState?: unknown };
  const libraryLabel = effectStateLabel(detail.libraryState);
  const observedLabel = effectStateLabel(detail.observedState);
  const isEffect = alert.reason === LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged;
  return (
    <li
      className="flex flex-col gap-3 rounded-lg border bg-card p-4"
      data-component="AlertRow"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-base font-semibold">
          {alert.documentTitle ?? t("pages.legalDiscovery.alerts.libraryDocumentFallback")}
        </h3>
        <Badge variant="outline">{t(ALERT_REASON_MESSAGE_KEYS[alert.reason])}</Badge>
      </div>
      {isEffect ? (
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          {libraryLabel ? (
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{t("pages.legalDiscovery.alerts.effectFrom")}</dt>
              <dd>{libraryLabel}</dd>
            </div>
          ) : null}
          {observedLabel ? (
            <div className="flex gap-2">
              <dt className="text-muted-foreground">{t("pages.legalDiscovery.alerts.effectTo")}</dt>
              <dd>{observedLabel}</dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <p className="text-sm">{t("pages.legalDiscovery.alerts.contentChangedDetail")}</p>
      )}
      <p className="text-sm text-muted-foreground">
        {t("pages.legalDiscovery.alerts.foundLabel")}: {formatDiscoveryTimestamp(alert.createdAt)}.{" "}
        {t("pages.legalDiscovery.alerts.nothingChangesNote")}
      </p>
      <div>
        <Button type="button" size="sm" disabled={busy} onClick={() => onAcknowledge(alert)}>
          {t("pages.legalDiscovery.actions.acknowledge")}
        </Button>
      </div>
    </li>
  );
}
