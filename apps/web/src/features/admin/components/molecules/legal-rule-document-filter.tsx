"use client";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { LegalRuleDocumentFilterProps } from "../../types/legal-rule-catalog.types";
import { catalogMessage as t } from "../../utils/legal-rule-catalog-message";
import { formatLegalDocumentTitle } from "../../utils/legal-rule-formatter";

export function LegalRuleDocumentFilter({
  documents,
  documentId,
  disabled,
  onChange,
  allDocuments,
  children,
}: LegalRuleDocumentFilterProps) {
  // Keep the document list beside the server-filtered panel on desktop and above it on narrow screens.
  // Let the page scroll so every source document is visible without a nested scrollbar.
  // Vertical tabs preserve keyboard navigation and the association with the active rule panel.
  return (
    <Tabs
      value={documentId}
      onValueChange={onChange}
      orientation="vertical"
      className="grid min-w-0 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)] lg:items-start"
    >
      <div className="min-w-0 rounded-xl border bg-card p-2">
        <p className="px-2 pt-1 pb-2 text-sm font-semibold">
          {t("filterBySourceFile")}
        </p>
        {/* Select every document at once; the per-file checkboxes in the list remain for finer choices. */}
        <div className="mx-1 mb-2 flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
          <Checkbox
            id="legal-rule-select-all-documents"
            checked={allDocuments.checked}
            disabled={allDocuments.disabled}
            onCheckedChange={allDocuments.onCheckedChange}
          />
          <Label
            htmlFor="legal-rule-select-all-documents"
            className="min-w-0 text-sm font-medium wrap-break-word"
          >
            {t("selectAllDocuments")}
          </Label>
        </div>
        <TabsList
          aria-label={t("filterBySourceFile")}
          className="flex-col items-stretch overflow-visible border-b-0 p-1"
        >
          {documents.map((document) => (
            <TabsTrigger
              key={document.documentId}
              value={document.documentId}
              disabled={disabled}
              className="w-full min-w-0 justify-start rounded-md border-s-2 border-b-0 px-3 py-2 text-left whitespace-normal wrap-break-word focus-visible:ring-inset data-active:bg-primary/10"
            >
              {/* Normalize the visible title while the tab stays keyed to the stored document ID. */}
              {formatLegalDocumentTitle(document.title)}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent value={documentId} className="space-y-3 pt-0">
        {children}
      </TabsContent>
    </Tabs>
  );
}
