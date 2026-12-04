import type { z } from "zod";
import type {
  AssessmentRuleImportResult,
  LegalRuleSourceProvision,
} from "@lcsp/contracts/legal-rule-catalog";
import type { LegalSourceDocumentView } from "@lcsp/contracts/legal-source";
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
// The filter needs only version-scoped document identity and a readable label.
export interface LegalRuleDocumentFilterProps {
  documents: readonly Pick<
    LegalSourceDocumentView,
    "documentId" | "title" | "originalFileName"
  >[];
  documentId: string | undefined;
  disabled: boolean;
  onChange: (documentId: string | undefined) => void;
}
