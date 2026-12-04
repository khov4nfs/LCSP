import type { PreparationRuleInput } from "@lcsp/contracts/legal-rule-catalog";
import { LEGAL_REFERENCE_RESOLUTION_STATES as ReferenceStates } from "@lcsp/contracts/legal-source";
import type { LegalRuleReferencePreviewProps } from "../../types/legal-rule-catalog.types";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import {
  formatLegalProvisions,
  formatLocator,
} from "../../utils/legal-rule-formatter";

/**
 * Business purpose: Keep source evidence accessible when a provision's reference has no unique target.
 * Business rules:
 * - Show the originating provision's text and document identity once if any target is missing or ambiguous.
 * - Display evidence inline. A recorded HTTP(S) source link is available for documents without a stored file.
 * Execution flow:
 * 1. Display each reference with its resolved excerpt or its resolution status.
 * 2. When any reference lacks a target, show the originating text and any eligible web source link.
 * Failure cases:
 * - An absent or unsupported web source URL leaves the originating text readable on its own.
 * Side effects:
 * - No mutation or automatic fetch. Opening evidence does not toggle the surrounding rule selection.
 */
export function LegalRuleReferencePreview({
  provision,
  sourceDocument,
  defaultOpen = false,
}: LegalRuleReferencePreviewProps & { defaultOpen?: boolean }) {
  const { referenceContext, description } = provision;
  if (!referenceContext?.length) return null;

  const showSource = referenceContext.some(({ target }) => !target);
  // Preserve the recorded web link for snapshots without a stored original.
  const sourceUrl = sourceDocument?.hasOriginal
    ? null
    : sourceDocument?.sourceUrl.trim();
  const externalSource =
    sourceUrl && /^https?:\/\//iu.test(sourceUrl) ? sourceUrl : null;

  return (
    <details
      open={defaultOpen}
      className="mt-2 cursor-auto border-l pl-3 text-xs"
      onClick={(event) => event.stopPropagation()}
    >
      <summary className="cursor-pointer font-medium text-foreground">
        {t("referenceContext")}
      </summary>
      <ul className="mt-2 space-y-2">
        {referenceContext.map(
          ({
            referenceId,
            text,
            resolutionState,
            requiredInstrument,
            target,
          }) => (
            <li key={referenceId}>
              {/* Omit the raw reference phrase when a resolved excerpt already renders the target heading. */}
              {!target?.excerpt.trim() && (
                <p className="font-medium text-foreground">{text}</p>
              )}
              {target ? (
                <>
                  {/* Omit raw documentTitle · structuralPath line; keep the reference text and excerpt directly readable. */}
                  <blockquote className="mt-1 whitespace-pre-wrap text-muted-foreground">
                    {formatLegalProvisions(target.excerpt)}
                  </blockquote>
                  {target.truncated && (
                    <p className="text-muted-foreground">
                      {t("referenceTruncated")}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="text-muted-foreground">
                    {t(
                      resolutionState === ReferenceStates.AMBIGUOUS
                        ? "referenceAmbiguous"
                        : "referenceUnresolved",
                    )}
                  </p>
                  {requiredInstrument && (
                    <p className="mt-0.5 font-medium text-amber-700 dark:text-amber-400">
                      {t("referenceMissingInstrument").replace(
                        "{instrument}",
                        requiredInstrument,
                      )}
                    </p>
                  )}
                </>
              )}
            </li>
          ),
        )}
      </ul>
      {showSource && (
        <div className="mt-3 space-y-1 border-t pt-2">
          <p className="font-medium text-foreground">{t("referenceOrigin")}</p>
          <blockquote className="max-h-48 overflow-auto whitespace-pre-wrap text-muted-foreground">
            {formatLegalProvisions(description)}
          </blockquote>
          {externalSource && (
            <a
              href={externalSource}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-primary underline"
            >
              {t("referenceOpenSource")}
            </a>
          )}
        </div>
      )}
    </details>
  );
}

/**
 * Business purpose: Render full resolved cross-reference context from a pinned PreparationRuleInput.
 * Business rules:
 * - Display each referenced phrase (e.g. "khoản 1 Điều này") with its formatted target locator and full node text.
 * - Unresolved or ambiguous references display their status without inventing target text.
 * Execution flow:
 * 1. Omit rendering when `referenceContext?.references` is empty.
 * 2. Render each reference with its formatted target locator and joined node contents.
 * Failure cases:
 * - Missing `referenceContext` or empty `references` returns null.
 * Side effects:
 * - None: pure read-only display.
 */
export function PreparationReferenceContextList({
  referenceContext,
}: {
  referenceContext?: PreparationRuleInput["referenceContext"] | null;
}) {
  const references = referenceContext?.references;
  if (!references?.length) return null;
  return (
    <div className="mt-2 space-y-2 border-l pl-3 text-xs">
      <p className="font-medium text-foreground">{t("referenceContext")}</p>
      <ul className="space-y-2">
        {references.map(({ referenceId, text, resolutionState, target }) => (
          <li key={referenceId} className="space-y-1">
            <p className="font-medium text-foreground">{text}</p>
            {target ? (
              <>
                <p className="text-muted-foreground">
                  {target.documentTitle} · {formatLocator(target.locator)}
                </p>
                <blockquote className="whitespace-pre-wrap wrap-break-word text-muted-foreground">
                  {target.nodes
                    .map((node) => node.content.trim())
                    .filter(Boolean)
                    .join("\n")}
                </blockquote>
              </>
            ) : (
              <p className="text-muted-foreground">
                {t(
                  resolutionState === ReferenceStates.AMBIGUOUS
                    ? "referenceAmbiguous"
                    : "referenceUnresolved",
                )}
              </p>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
