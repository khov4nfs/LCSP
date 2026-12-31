import type { LegalSourceReadinessProps } from "../../types/legal-source-lifecycle.types";
import { CheckCircle2Icon, CircleAlertIcon } from "lucide-react";
import {
  LEGAL_RETRIEVAL_INDEX_STATUSES,
  LEGAL_SOURCE_VERSION_BLOCKERS,
} from "@lcsp/contracts/legal-source";
import { resolveAppMessage as t } from "@/lib/i18n";
import { LegalSourceBlockerList } from "./legal-source-blocker-list";

/**
 * Business purpose: Explain technical readiness separately from legal admission before activation.
 * Business rules: Document counts and index status come from the server; official-corpus admission is read from the server blocker list and is never inferred client-side.
 * Execution flow:
 * 1. Display document, processing and structural checks from the selected version.
 * 2. Show server blockers and the admission check exactly as the server reports them.
 * Failure cases: Missing documents or index are failed checks; admission passes only when the server lists no official-corpus blocker.
 * Side effects: Read-only presentation; does not authorize activation or mutate the version.
 */
export function LegalSourceReadinessChecklist({
  version,
}: LegalSourceReadinessProps) {
  const checks = [
    {
      key: "pages.legalLifecycle.documentsCheck",
      passed: version.documentCount > 0,
    },
    {
      key: "pages.legalLifecycle.processingCheck",
      passed:
        version.documentCount > 0 &&
        version.readyDocumentCount === version.documentCount,
    },
    {
      key: "pages.legalLifecycle.indexCheck",
      passed: version.index?.status === LEGAL_RETRIEVAL_INDEX_STATUSES.VALID,
    },
    {
      key: "pages.legalLifecycle.admissionCheck",
      passed:
        version.documentCount > 0 &&
        !version.blockers.includes(
          LEGAL_SOURCE_VERSION_BLOCKERS.OFFICIAL_CORPUS_REQUIRED,
        ),
    },
  ] as const;
  return (
    <div className="space-y-4">
      <ul
        className="divide-y rounded-lg border"
        aria-label={t("pages.legalLifecycle.readiness")}
      >
        {checks.map(({ key, passed }) => (
          <li
            key={key}
            className="flex items-start justify-between gap-3 p-3 text-sm"
          >
            <span>{t(key)}</span>
            <span
              className={
                passed
                  ? "flex shrink-0 items-center gap-1 text-emerald-700 dark:text-emerald-300"
                  : "flex shrink-0 items-center gap-1 text-destructive"
              }
            >
              {passed ? (
                <CheckCircle2Icon className="size-4" aria-hidden="true" />
              ) : (
                <CircleAlertIcon className="size-4" aria-hidden="true" />
              )}
              {t(
                passed
                  ? "pages.legalLifecycle.passed"
                  : "pages.legalLifecycle.blocked",
              )}
            </span>
          </li>
        ))}
      </ul>
      {version.blockers.includes(
        LEGAL_SOURCE_VERSION_BLOCKERS.OFFICIAL_CORPUS_REQUIRED,
      ) ? (
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{t("pages.legalLifecycle.admissionMissing")}</p>
          {/* Older servers omit per-file results. Only name explicitly rejected originals. */}
          <ul className="list-disc pl-5">
            {version.documents
              .filter((doc) => doc.officialOriginalAdmitted === false)
              .map((doc) => (
                <li key={doc.id} className="wrap-anywhere">
                  {doc.title} ({doc.originalFileName ?? doc.documentId})
                </li>
              ))}
          </ul>
        </div>
      ) : null}
      {version.blockers.length > 0 ? (
        <LegalSourceBlockerList blockers={version.blockers} />
      ) : null}
    </div>
  );
}
