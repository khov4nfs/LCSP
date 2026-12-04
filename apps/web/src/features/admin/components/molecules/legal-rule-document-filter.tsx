"use client";

import { Button } from "@/components/ui/button";
import type { LegalRuleDocumentFilterProps } from "../../types/legal-rule-catalog.types";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";

export function LegalRuleDocumentFilter({
  documents,
  documentId,
  disabled,
  onChange,
}: LegalRuleDocumentFilterProps) {
  if (!documents.length) return null;

  // Use pressed buttons for a single list filter so controls keep their keyboard behavior as the list changes.
  return (
    <div
      role="group"
      aria-label={t("filterBySourceFile")}
      className="flex min-w-0 items-start gap-2 overflow-x-auto pb-2"
    >
      <Button
        type="button"
        variant={documentId === undefined ? "secondary" : "ghost"}
        aria-pressed={documentId === undefined}
        disabled={disabled}
        onClick={() => onChange(undefined)}
        size="sm"
      >
        {t("allSourceFiles")}
      </Button>
      {documents.map((document) => (
        <Button
          key={document.documentId}
          type="button"
          variant={documentId === document.documentId ? "secondary" : "ghost"}
          aria-pressed={documentId === document.documentId}
          disabled={disabled}
          onClick={() => onChange(document.documentId)}
          size="sm"
          className="h-auto min-h-8 max-w-64 shrink-0 whitespace-normal text-left wrap-break-word"
        >
          {document.originalFileName ?? document.title}
        </Button>
      ))}
    </div>
  );
}
