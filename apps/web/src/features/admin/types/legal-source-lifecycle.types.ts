import type {
  LegalSourceDocumentView,
  LegalSourceVersionDetail,
} from "@lcsp/contracts/legal-source";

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
  pending: boolean;
  errorKey: string | null;
  onConfirm: () => void;
};

export type LegalSourceDocumentFormProps = LegalSourceAddDocumentProps & { onSuccess?: () => void };
