import type { Locale } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import {
  PRICING_DETAIL_KINDS,
  type PricingDetailField,
  type PricingDetailTarget,
} from "../types/admin-pricing.types";

/**
 * Business purpose: Separate operational pricing facts from technical references for read-only inspection.
 * Business rules:
 * - Identity comes from the inspected record or its pinned snapshot; a missing snapshot never borrows the current model price.
 * - Historical metadata and missing values remain explicit and no effective interval is invented for a snapshot.
 * - Dates explicitly use UTC to match the field labels, independently of the browser or server time zone.
 * Execution flow: 1. Resolve pinned identity/rates. 2. Project effective or publication facts. 3. Preserve references and audit metadata separately.
 * Failure cases:
 * - Missing snapshot/interval values display the localized missing marker instead of fabricated prices or dates.
 * Side effects:
 * - Pure read projection; no provider call, price mutation or wallet change.
 */
export function pricingDetailView(target: PricingDetailTarget, locale: Locale) {
  // The visible field labels promise UTC; the general locale formatter instead follows the host time zone.
  const utc = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  const none = resolveAppMessage("pages.admin.pricing.labels.none");
  const openEnded = resolveAppMessage("pages.admin.pricing.labels.openEnded");
  const identity =
    target.kind === PRICING_DETAIL_KINDS.assignment
      ? target.snapshot
      : target.item;
  const rates =
    target.kind === PRICING_DETAIL_KINDS.coverage
      ? target.item.rates
      : target.kind === PRICING_DETAIL_KINDS.assignment
        ? target.snapshot
        : target.item;
  const model =
    identity && "resolvedModel" in identity
      ? (identity.resolvedModel ?? none)
      : none;
  const provider =
    identity && "provider" in identity ? (identity.provider ?? none) : none;
  const summary: PricingDetailField[] = [
    { field: "provider", value: provider },
  ];
  const technical: PricingDetailField[] = [
    { field: "normalizedScopeKey", value: target.item.normalizedScopeKey },
  ];
  const copyableId =
    target.kind === PRICING_DETAIL_KINDS.coverage
      ? (target.item.snapshotId ?? target.item.assignmentId)
      : target.item.id;
  switch (target.kind) {
    case PRICING_DETAIL_KINDS.coverage:
      summary.push(
        {
          field: "effectiveFrom",
          value: target.item.effectiveFrom
            ? utc.format(new Date(target.item.effectiveFrom))
            : none,
        },
        {
          field: "effectiveTo",
          value: target.item.effectiveTo
            ? utc.format(new Date(target.item.effectiveTo))
            : target.item.hasCoverage
              ? openEnded
              : none,
        },
      );
      technical.push(
        { field: "assignmentId", value: target.item.assignmentId ?? none },
        { field: "snapshotId", value: target.item.snapshotId ?? none },
      );
      break;
    case PRICING_DETAIL_KINDS.assignment:
      summary.push(
        {
          field: "effectiveFrom",
          value: utc.format(new Date(target.item.effectiveFrom)),
        },
        {
          field: "effectiveTo",
          value: target.item.effectiveTo
            ? utc.format(new Date(target.item.effectiveTo))
            : openEnded,
        },
        { field: "auditReason", value: target.item.auditReason ?? none },
      );
      technical.push(
        { field: "assignmentId", value: target.item.id },
        { field: "snapshotId", value: target.item.tariffSnapshotId },
        { field: "version", value: `v${target.item.version}` },
        {
          field: "supersededByAssignmentId",
          value: target.item.supersededByAssignmentId ?? none,
        },
        { field: "supersededBy", value: target.item.supersededBy ?? none },
        {
          field: "supersededAt",
          value: target.item.supersededAt
            ? utc.format(new Date(target.item.supersededAt))
            : none,
        },
        { field: "createdBy", value: target.item.createdBy },
      );
      // Unified history inspects the interval and its pinned price together; keep publication evidence reachable.
      if (target.snapshot) {
        summary.push(
          { field: "version", value: `v${target.snapshot.version}` },
          {
            field: "publishedAt",
            value: utc.format(new Date(target.snapshot.publishedAt)),
          },
        );
        technical.push(
          { field: "idempotencyKey", value: target.snapshot.idempotencyKey },
          {
            field: "requestFingerprint",
            value: target.snapshot.requestFingerprint,
          },
          { field: "publishedBy", value: target.snapshot.publishedBy },
        );
      }
      break;
    case PRICING_DETAIL_KINDS.snapshot:
      summary.push(
        { field: "version", value: `v${target.item.version}` },
        {
          field: "publishedAt",
          value: utc.format(new Date(target.item.publishedAt)),
        },
        { field: "auditReason", value: target.item.auditReason },
      );
      technical.push(
        { field: "snapshotId", value: target.item.id },
        { field: "sourceDraftId", value: target.item.sourceDraftId ?? none },
        {
          field: "accountingUnitVersion",
          value: `v${target.item.accountingUnitVersion}`,
        },
        { field: "idempotencyKey", value: target.item.idempotencyKey },
        { field: "requestFingerprint", value: target.item.requestFingerprint },
        { field: "publishedBy", value: target.item.publishedBy },
      );
      break;
    case PRICING_DETAIL_KINDS.draft:
      summary.push(
        { field: "version", value: `v${target.item.version}` },
        {
          field: "updatedAt",
          value: utc.format(new Date(target.item.updatedAt)),
        },
      );
      technical.push(
        { field: "draftId", value: target.item.id },
        {
          field: "publishedSnapshotId",
          value: target.item.publishedSnapshotId ?? none,
        },
        { field: "createdBy", value: target.item.createdBy },
        { field: "updatedBy", value: target.item.updatedBy },
      );
  }
  return { model, summary, technical, rates, copyableId };
}
