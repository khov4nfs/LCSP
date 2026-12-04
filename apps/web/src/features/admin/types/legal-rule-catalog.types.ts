import type { z } from "zod";
import type { ReactNode } from "react";
import type {
  AssessmentRuleImportResult,
  LegalRuleFilter,
  LegalRuleSourceProvision,
  legalRuleSelectionResultSchema,
} from "@lcsp/contracts/legal-rule-catalog";
import type { LegalSourceDocumentView } from "@lcsp/contracts/legal-source";
import type { LEGAL_RULE_WORKFLOW_MODES } from "../config/legal-rule-catalog.config";
import type { assessmentRuleImportFormSchema } from "../schemas/assessment-rule-import-form.schema";
import type {
  legalRuleCatalogFormSchema,
  legalRuleFormSchema,
} from "../schemas/legal-rule-catalog-form.schema";
export type CatalogFormValues = z.infer<typeof legalRuleCatalogFormSchema>;
export type RuleFormValues = z.infer<typeof legalRuleFormSchema>;

// The preview needs only inline evidence and optionally the selected document's recorded web source.
export interface LegalRuleReferencePreviewProps {
  provision: Pick<
    LegalRuleSourceProvision,
    "documentTitle" | "description" | "referenceContext"
  >;
  sourceDocument?: Pick<
    LegalSourceDocumentView,
    "hasOriginal" | "sourceUrl"
  > | null;
}

export type AssessmentRuleImportFormValues = z.infer<
  typeof assessmentRuleImportFormSchema
>;
// What one document's server call produced; the message of a failure is already resolved copy.
export type AssessmentRuleImportOutcome =
  | { kind: "RESULT"; result: AssessmentRuleImportResult }
  | { kind: "ERROR"; message: string };
// Tabs use the pinned document identity and the title resolved by the legal-source API.
export interface LegalRuleDocumentFilterProps {
  documents: readonly Pick<
    LegalSourceDocumentView,
    "documentId" | "title"
  >[];
  documentId: string;
  disabled: boolean;
  onChange: (documentId: string) => void;
  // One checkbox that selects every document of the catalog at once, for the active workflow mode.
  allDocuments: {
    checked: boolean;
    disabled: boolean;
    onCheckedChange: (checked: boolean) => void;
  };
  children: ReactNode;
}

// A null scope belongs to an explicitly selected whole-catalog batch.
export interface CatalogScopedSelection<T> {
  rules: ReadonlyMap<string, T>;
  revision: number | null;
  bulkFilters?: LegalRuleFilter;
  preview?: z.infer<typeof legalRuleSelectionResultSchema>;
}

export type LegalRuleWorkflowMode =
  (typeof LEGAL_RULE_WORKFLOW_MODES)[keyof typeof LEGAL_RULE_WORKFLOW_MODES];

// The mode switch only reports the chosen mode; the parent maps it to the list filter.
export interface LegalRuleModeSwitchProps {
  mode: LegalRuleWorkflowMode;
  disabled: boolean;
  onChange: (mode: LegalRuleWorkflowMode) => void;
}

// The sticky summary acts on the catalog-wide selection of the active mode, independently of the active document.
export interface LegalRuleCatalogSelectionBarProps {
  mode: LegalRuleWorkflowMode;
  count: number;
  disabled: boolean;
  canSubmit: boolean;
  onClear: () => void;
  onSubmit: () => void;
}
