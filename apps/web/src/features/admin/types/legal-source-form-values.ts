import type { z } from "zod";

import type {
  importLegalSourceDocumentFormSchema,
  startLegalSourceVersionFormSchema,
  uploadLegalSourceDocumentFormSchema,
} from "../schemas/legal-source-form-schemas";

export type StartLegalSourceVersionFormValues = z.input<
  typeof startLegalSourceVersionFormSchema
>;
export type StartLegalSourceVersionSubmission = z.output<
  typeof startLegalSourceVersionFormSchema
>;
export type UploadLegalSourceDocumentFormValues = z.input<
  typeof uploadLegalSourceDocumentFormSchema
>;
export type UploadLegalSourceDocumentSubmission = z.output<
  typeof uploadLegalSourceDocumentFormSchema
>;
export type ImportLegalSourceDocumentFormValues = z.input<
  typeof importLegalSourceDocumentFormSchema
>;
export type ImportLegalSourceDocumentSubmission = z.output<
  typeof importLegalSourceDocumentFormSchema
>;
