import type {
  LegalSourceDocumentView,
  LegalSourceVersionDetail,
} from "@lcsp/contracts/legal-source";
import type { LegalRelationEffectSummary } from "./legal-relation-effect-summary.types";

export type LegalSourceReadinessProps = { version: LegalSourceVersionDetail };
export type LegalSourceDocumentStatusProps = {
  document: LegalSourceDocumentView;
};
export type LegalSourceAddDocumentProps = { versionId: string };
export type LegalSourceDocumentDialogProps = LegalSourceAddDocumentProps & {
  importFromUrl?: boolean;
  onSuccess: () => void;
};
export type LegalSourceActivationDialogProps = LegalSourceReadinessProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeVersion?: string;
  /** The library version list is still loading, so the active version is not yet known. */
  activeVersionLoading?: boolean;
  /** The library version list failed to load, so the active version cannot be shown or trusted. */
  activeVersionUnavailable?: boolean;
  /** Auto-confirmed relation effects the activation will apply; omitted until the relations are loaded. */
  relationEffectSummary?: LegalRelationEffectSummary;
  pending: boolean;
  errorKey: string | null;
  onConfirm: () => void;
};

export type LegalSourceDocumentFormProps = LegalSourceAddDocumentProps & { onSuccess?: () => void };
