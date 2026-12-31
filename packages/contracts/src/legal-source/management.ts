import { z } from "zod";

import {
  LEGAL_REFERENCE_RESOLUTION_STATES,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
} from "./statuses.ts";
import { LEGAL_SOURCE_ERROR_CODES } from "./error-codes.ts";

/** Where a managed document's original bytes came from. MIGRATED rows predate managed ingestion. */
export const LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES = {
  OPERATIVE: "OPERATIVE",
  REFERENCE_ONLY: "REFERENCE_ONLY",
} as const;
export type LegalSourceDocumentCorpusRole =
  (typeof LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES)[keyof typeof LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES];
export const REFERENCE_ONLY_TARGET_REASON = "REFERENCE_ONLY_TARGET";
export const updateLegalSourceDocumentCorpusRoleSchema = z.strictObject({
  corpusRole: z.enum(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES),
});
export type UpdateLegalSourceDocumentCorpusRole = z.infer<
  typeof updateLegalSourceDocumentCorpusRoleSchema
>;

export const LEGAL_SOURCE_DOCUMENT_ORIGINS = {
  UPLOAD: "UPLOAD",
  URL_IMPORT: "URL_IMPORT",
  MIGRATED: "MIGRATED",
} as const;
export type LegalSourceDocumentOrigin =
  (typeof LEGAL_SOURCE_DOCUMENT_ORIGINS)[keyof typeof LEGAL_SOURCE_DOCUMENT_ORIGINS];

/** Per-document ingestion lifecycle. A version is only activatable when every document is READY. */
export const LEGAL_SOURCE_DOCUMENT_INGESTION_STATES = {
  PENDING: "PENDING",
  PROCESSING: "PROCESSING",
  READY: "READY",
  FAILED: "FAILED",
} as const;
export type LegalSourceDocumentIngestionState =
  (typeof LEGAL_SOURCE_DOCUMENT_INGESTION_STATES)[keyof typeof LEGAL_SOURCE_DOCUMENT_INGESTION_STATES];

export const LEGAL_RETRIEVAL_INDEX_STATUSES = {
  BUILDING: "BUILDING",
  VALID: "VALID",
  INVALID: "INVALID",
} as const;
export type LegalRetrievalIndexStatus =
  (typeof LEGAL_RETRIEVAL_INDEX_STATUSES)[keyof typeof LEGAL_RETRIEVAL_INDEX_STATUSES];

/** What the ingestion runtime reports for one attempt. */
export const LEGAL_SOURCE_INGESTION_OUTCOMES = {
  READY: "READY",
  FAILED: "FAILED",
} as const;

/** Why a document could not be ingested. Never carries document content. */
export const LEGAL_SOURCE_DOCUMENT_FAILURE_CODES = {
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  EXTRACTION_FAILED: "EXTRACTION_FAILED",
  NO_EXTRACTABLE_TEXT: "NO_EXTRACTABLE_TEXT",
  NO_CHUNKS: "NO_CHUNKS",
  CHUNK_LIMIT_EXCEEDED: "CHUNK_LIMIT_EXCEEDED",
  DUPLICATE_LOCATOR: "DUPLICATE_LOCATOR",
  RUNTIME_UNAVAILABLE: "RUNTIME_UNAVAILABLE",
} as const;
export type LegalSourceDocumentFailureCode =
  (typeof LEGAL_SOURCE_DOCUMENT_FAILURE_CODES)[keyof typeof LEGAL_SOURCE_DOCUMENT_FAILURE_CODES];

/**
 * Content that was detected but not extracted. A gap is reported, never guessed around: a source with a gap is
 * partially extracted and no consumer may claim it was read in full.
 */
export const LEGAL_SOURCE_EXTRACTION_GAP_KINDS = {
  /** A PDF page has no text layer (for example a scanned page); `page` is its 1-based number. */
  NO_TEXT_LAYER: "NO_TEXT_LAYER",
  /** Word automatic numbering the extractor cannot render; `page` is null. */
  UNSUPPORTED_NUMBERING: "UNSUPPORTED_NUMBERING",
} as const;
export type LegalSourceExtractionGapKind =
  (typeof LEGAL_SOURCE_EXTRACTION_GAP_KINDS)[keyof typeof LEGAL_SOURCE_EXTRACTION_GAP_KINDS];

/** Legal effect is source metadata, separate from ingestion/index lifecycle. */
export const LEGAL_SOURCE_CHUNK_STATUSES = {
  EFFECTIVE: "EFFECTIVE",
  REPEALED: "REPEALED",
  FUTURE: "FUTURE",
  UNKNOWN: "UNKNOWN",
} as const;
export type LegalSourceChunkStatus =
  (typeof LEGAL_SOURCE_CHUNK_STATUSES)[keyof typeof LEGAL_SOURCE_CHUNK_STATUSES];

/** The document formats the managed ingestion can read. Anything else is refused at the door. */
export const LEGAL_SOURCE_MEDIA_TYPES = {
  PDF: "application/pdf",
  HTML: "text/html",
  PLAIN_TEXT: "text/plain",
  MARKDOWN: "text/markdown",
  DOCX: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;
export type LegalSourceMediaType =
  (typeof LEGAL_SOURCE_MEDIA_TYPES)[keyof typeof LEGAL_SOURCE_MEDIA_TYPES];
export const LEGAL_SOURCE_SUPPORTED_MEDIA_TYPES: readonly LegalSourceMediaType[] =
  Object.values(LEGAL_SOURCE_MEDIA_TYPES);

/**
 * How a document's text is split into addressable chunks. The heading vocabulary of each profile
 * lives in the ingestion runtime's configuration, never in a caller or in generic code.
 */
export const LEGAL_SOURCE_STRUCTURE_PROFILES = {
  AUTO: "AUTO",
  ARTICLES: "ARTICLES",
  NUMBERED_SECTIONS: "NUMBERED_SECTIONS",
  PARAGRAPHS: "PARAGRAPHS",
} as const;
export type LegalSourceStructureProfile =
  (typeof LEGAL_SOURCE_STRUCTURE_PROFILES)[keyof typeof LEGAL_SOURCE_STRUCTURE_PROFILES];

export const LEGAL_SOURCE_LIMITS = {
  // Limits apply to the version's document operations after parent metadata retirement.
  maxDocumentBytes: 25 * 1024 * 1024,
  maxDocumentsPerVersion: 100,
  maxChunksPerDocument: 20000,
  maxTitleLength: 240,
  maxUrlLength: 2048,
  maxEffectStatusLength: 80,
  maxChunkPageSize: 100,
} as const;

/** What stops a Legal Source Version from being activated right now. */
export const LEGAL_SOURCE_VERSION_BLOCKERS = {
  NO_DOCUMENTS: "NO_DOCUMENTS",
  DOCUMENT_NOT_READY: "DOCUMENT_NOT_READY",
  VERSION_NOT_DRAFT: "VERSION_NOT_DRAFT",
  INDEX_NOT_VALID: "INDEX_NOT_VALID",
  OFFICIAL_CORPUS_REQUIRED: "OFFICIAL_CORPUS_REQUIRED",
} as const;
export type LegalSourceVersionBlocker =
  (typeof LEGAL_SOURCE_VERSION_BLOCKERS)[keyof typeof LEGAL_SOURCE_VERSION_BLOCKERS];

export const LEGAL_SOURCE_MANAGEMENT_ERROR_CODES = {
  requestInvalid: "LEGAL_SOURCE_REQUEST_INVALID",
  sourceNotFound: LEGAL_SOURCE_ERROR_CODES.sourceNotFound,
  // Version and document operations retain their existing problem codes after source retirement.
  documentNotFound: "LEGAL_SOURCE_DOCUMENT_NOT_FOUND",
  versionImmutable: "LEGAL_SOURCE_VERSION_IMMUTABLE",
  versionNotReady: "LEGAL_SOURCE_VERSION_NOT_READY",
  versionInUse: "LEGAL_SOURCE_VERSION_IN_USE",
  documentUnsupportedMediaType: "LEGAL_SOURCE_DOCUMENT_UNSUPPORTED_MEDIA_TYPE",
  documentTooLarge: "LEGAL_SOURCE_DOCUMENT_TOO_LARGE",
  documentEmpty: "LEGAL_SOURCE_DOCUMENT_EMPTY",
  documentDuplicate: "LEGAL_SOURCE_DOCUMENT_DUPLICATE",
  documentLimitReached: "LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED",
  documentNotRetryable: "LEGAL_SOURCE_DOCUMENT_NOT_RETRYABLE",
  ingestionResultInvalid: "LEGAL_SOURCE_INGESTION_RESULT_INVALID",
  importUrlRejected: "LEGAL_SOURCE_IMPORT_URL_REJECTED",
  importFetchFailed: "LEGAL_SOURCE_IMPORT_FETCH_FAILED",
  relationNotFound: "LEGAL_SOURCE_RELATION_NOT_FOUND",
  relationNotReviewable: "LEGAL_SOURCE_RELATION_NOT_REVIEWABLE",
} as const;
export type LegalSourceManagementErrorCode =
  (typeof LEGAL_SOURCE_MANAGEMENT_ERROR_CODES)[keyof typeof LEGAL_SOURCE_MANAGEMENT_ERROR_CODES];

/** Why a URL import was refused before any byte was kept. */
export const LEGAL_SOURCE_IMPORT_REJECTION_REASONS = {
  INVALID_URL: "INVALID_URL",
  SCHEME_NOT_HTTPS: "SCHEME_NOT_HTTPS",
  CREDENTIALS_IN_URL: "CREDENTIALS_IN_URL",
  PORT_NOT_ALLOWED: "PORT_NOT_ALLOWED",
  HOST_IS_ADDRESS: "HOST_IS_ADDRESS",
  HOST_NOT_RESOLVABLE: "HOST_NOT_RESOLVABLE",
  ADDRESS_NOT_PUBLIC: "ADDRESS_NOT_PUBLIC",
  TOO_MANY_REDIRECTS: "TOO_MANY_REDIRECTS",
  REDIRECT_REJECTED: "REDIRECT_REJECTED",
  RESPONSE_NOT_OK: "RESPONSE_NOT_OK",
  CONTENT_TYPE_NOT_ALLOWED: "CONTENT_TYPE_NOT_ALLOWED",
  RESPONSE_TOO_LARGE: "RESPONSE_TOO_LARGE",
  RESPONSE_EMPTY: "RESPONSE_EMPTY",
  TIMED_OUT: "TIMED_OUT",
  CONNECTION_FAILED: "CONNECTION_FAILED",
  SOURCE_RESPONSE_INVALID: "SOURCE_RESPONSE_INVALID",
} as const;
export type LegalSourceImportRejectionReason =
  (typeof LEGAL_SOURCE_IMPORT_REJECTION_REASONS)[keyof typeof LEGAL_SOURCE_IMPORT_REJECTION_REASONS];

/** Command asking the ingestion runtime to read one stored document and write its chunks. */
export const LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND =
  "command.legal-source.document-ingest.requested.v1";

/** Index the managed ingestion produces: deterministic structural validation, no embeddings. */
export const LEGAL_SOURCE_STRUCTURAL_INDEX = {
  suffix: "structural-v1",
  tool: "legal-source-structural-validation",
  toolVersion: "1.0.0",
  manifestScheme: "structural-validation",
  integrityScheme: "structural-integrity",
} as const;

const sha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/);
/**
 * Business purpose: Normalize optional legal-source management text without persisting blank values.
 *
 * Business rules:
 * - Trim supplied strings and enforce the caller's maximum length; blank text becomes undefined and omitted values remain optional.
 *
 * Execution flow:
 * 1. Construct the bounded trimmed string schema.
 * 2. Attach empty-to-undefined normalization and optional-input handling.
 *
 * Failure cases:
 * - Non-string or overlength input fails when parsed; the schema does not invent missing metadata.
 *
 * Side effects:
 * - Pure schema construction; normalization runs only during later validation.
 */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? undefined : value))
    .optional();

// Admin draft creation accepts only a version pin within the single library.
export const createLegalSourceVersionRequestSchema = z.strictObject({
  /** Start from the documents of any existing version instead of an empty draft. */
  basedOnVersionId: z.uuid().optional(),
});
export type CreateLegalSourceVersionRequest = z.infer<
  typeof createLegalSourceVersionRequestSchema
>;

export const legalSourceProvisionStatusesSchema = z.record(
  z.string().trim().min(1).max(300),
  z
    .strictObject({
      status: z.enum(
        Object.values(LEGAL_SOURCE_CHUNK_STATUSES) as [
          LegalSourceChunkStatus,
          ...LegalSourceChunkStatus[],
        ],
      ),
      sourceRef: optionalText(500),
    })
    .refine(
      (entry) =>
        entry.status === LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN ||
        Boolean(entry.sourceRef),
      { message: "A known legal effect status requires a source reference" },
    ),
);
const provisionStatusesInputSchema = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}, legalSourceProvisionStatusesSchema.optional());

const documentMetadataShape = {
  corpusRole: z.enum(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES).optional(),
  title: optionalText(LEGAL_SOURCE_LIMITS.maxTitleLength),
  structureProfile: z
    .enum(
      Object.values(LEGAL_SOURCE_STRUCTURE_PROFILES) as [
        LegalSourceStructureProfile,
        ...LegalSourceStructureProfile[],
      ],
    )
    .default(LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO),
  sourceEffectStatus: optionalText(LEGAL_SOURCE_LIMITS.maxEffectStatusLength),
  effectiveDate: z.iso.date().optional(),
  /** Per-provision status asserted by the pinned source metadata; omissions remain UNKNOWN. */
  provisionStatuses: provisionStatusesInputSchema,
};

/** Metadata that accompanies the raw bytes of an upload (the bytes are the request body). */
export const uploadLegalSourceDocumentMetadataSchema = z.strictObject({
  fileName: z.string().trim().min(1).max(255),
  ...documentMetadataShape,
});
export type UploadLegalSourceDocumentMetadata = z.infer<
  typeof uploadLegalSourceDocumentMetadataSchema
>;

export const importLegalSourceDocumentRequestSchema = z.strictObject({
  url: z.string().trim().min(1).max(LEGAL_SOURCE_LIMITS.maxUrlLength),
  ...documentMetadataShape,
});
export type ImportLegalSourceDocumentRequest = z.infer<
  typeof importLegalSourceDocumentRequestSchema
>;

export const updateLegalSourceDocumentEffectSchema = z
  .strictObject({
    status: z.enum(
      Object.values(LEGAL_SOURCE_CHUNK_STATUSES) as [
        LegalSourceChunkStatus,
        ...LegalSourceChunkStatus[],
      ],
    ),
    sourceRef: optionalText(500),
    effectiveDate: z.union([z.iso.date(), z.null()]).optional(),
    provisionStatuses: legalSourceProvisionStatusesSchema.default({}),
  })
  .refine(
    (input) =>
      input.status === LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN ||
      Boolean(input.sourceRef),
    { message: "A known legal effect status requires a source reference" },
  );
export type UpdateLegalSourceDocumentEffect = z.infer<
  typeof updateLegalSourceDocumentEffectSchema
>;

export const legalSourceChunkQuerySchema = z.strictObject({
  // An exact locator narrows the read within the already authorized document.
  locator: z.string().trim().min(1).max(512).optional(),
  // Optional full-document filter applied across locators, human-readable labels, hierarchy, and text.
  search: z.string().trim().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(LEGAL_SOURCE_LIMITS.maxChunkPageSize)
    .default(25),
});
export type LegalSourceChunkQuery = z.infer<typeof legalSourceChunkQuerySchema>;

const lifecycleStatusSchema = z.enum(
  Object.values(LEGAL_SOURCE_LIFECYCLE_STATUSES) as [string, ...string[]],
);
const ingestionStateSchema = z.enum(
  Object.values(LEGAL_SOURCE_DOCUMENT_INGESTION_STATES) as [
    LegalSourceDocumentIngestionState,
    ...LegalSourceDocumentIngestionState[],
  ],
);
const originSchema = z.enum(
  Object.values(LEGAL_SOURCE_DOCUMENT_ORIGINS) as [
    LegalSourceDocumentOrigin,
    ...LegalSourceDocumentOrigin[],
  ],
);
const blockerSchema = z.enum(
  Object.values(LEGAL_SOURCE_VERSION_BLOCKERS) as [
    LegalSourceVersionBlocker,
    ...LegalSourceVersionBlocker[],
  ],
);

export const legalSourceDocumentViewSchema = z.strictObject({
  /** The API verifies the original bytes against the approved publication pins. */
  officialOriginalAdmitted: z.boolean().optional(),
  id: z.string(),
  documentId: z.string(),
  title: z.string(),
  origin: originSchema,
  ingestionState: ingestionStateSchema,
  failureCode: z.string().nullable(),
  attempt: z.number().int(),
  mediaType: z.string().nullable(),
  originalFileName: z.string().nullable(),
  byteLength: z.number().int().nullable(),
  sourceUrl: z.string(),
  sourceSha256: sha256Schema.or(z.string()),
  sourceEffectStatus: z.string(),
  corpusRole: z
    .enum(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES)
    .default(LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.OPERATIVE),
  effectiveDate: z.string().nullable(),
  structureProfile: z.string().nullable(),
  chunkCount: z.number().int(),
  /** Provenance of an import: requested and final URL, retrieval time, HTTP status. */
  provenance: z.record(z.string(), z.unknown()).nullable(),
  /** What the extractor reported: tool, version, page and text counts. */
  extraction: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
  ingestedAt: z.string().nullable(),
  hasOriginal: z.boolean(),
  canRetry: z.boolean(),
  /** True when a READY draft document can be re-chunked from its stored original. */
  canRechunk: z.boolean(),
  canRemove: z.boolean(),
});
export type LegalSourceDocumentView = z.infer<
  typeof legalSourceDocumentViewSchema
>;

export const legalSourceIndexViewSchema = z.strictObject({
  version: z.string(),
  status: z.enum(
    Object.values(LEGAL_RETRIEVAL_INDEX_STATUSES) as [
      LegalRetrievalIndexStatus,
      ...LegalRetrievalIndexStatus[],
    ],
  ),
  contentHash: z.string(),
  validatedAt: z.string().nullable(),
});

export const legalSourceVersionSummarySchema = z.strictObject({
  id: z.string(),
  version: z.string(),
  status: lifecycleStatusSchema,
  basedOnVersionId: z.string().nullable(),
  createdAt: z.string(),
  activatedAt: z.string().nullable(),
  documentCount: z.number().int(),
  readyDocumentCount: z.number().int(),
  chunkCount: z.number().int(),
});
export type LegalSourceVersionSummary = z.infer<
  typeof legalSourceVersionSummarySchema
>;

/** Prefix of the auto-generated version label of the single legal library (e.g. `legal-library.v3`). */
export const LEGAL_LIBRARY_VERSION_LABEL_PREFIX = "legal-library";

export const legalLibraryVersionListSchema = z.strictObject({
  items: z.array(legalSourceVersionSummarySchema),
  /** Whether a new draft version can be started (no other draft is open). */
  canCreateVersion: z.boolean(),
  openDraftVersionId: z.string().nullable(),
});
export type LegalLibraryVersionList = z.infer<
  typeof legalLibraryVersionListSchema
>;

// The version is the admin detail identity. Strict parsing rejects former parent-source payloads.
export const legalSourceVersionDetailSchema = z.strictObject({
  ...legalSourceVersionSummarySchema.shape,
  documents: z.array(legalSourceDocumentViewSchema),
  index: legalSourceIndexViewSchema.nullable(),
  blockers: z.array(blockerSchema),
  canAddDocuments: z.boolean(),
  canActivate: z.boolean(),
  canDiscard: z.boolean(),
  /** Rule sets prepared from this version; a referenced version is never deleted. */
  ruleSetCount: z.number().int(),
  /** External legal instruments referenced in this version (e.g. "Luật Trí tuệ nhân tạo số 134/2025/QH15") that are missing from its documents. */
  missingReferencedInstruments: z.array(z.string().min(1)).optional(),
});
export type LegalSourceVersionDetail = z.infer<
  typeof legalSourceVersionDetailSchema
>;

// Display-only resolved cross-reference preview for chunk inspection UI.
export const legalSourceChunkReferenceContextSchema = z.strictObject({
  referenceId: z.string().min(1),
  text: z.string().min(1),
  resolutionState: z.enum(LEGAL_REFERENCE_RESOLUTION_STATES),
  // Explicit instrument name & number (e.g. "Luật Trí tuệ nhân tạo số 134/2025/QH15") when target is missing from this version.
  requiredInstrument: z.string().min(1).optional(),
  target: z
    .strictObject({
      documentId: z.string().min(1),
      documentTitle: z.string(),
      locator: z.string().min(1),
      excerpt: z.string().max(1200),
      truncated: z.boolean(),
    })
    .nullable(),
});
export type LegalSourceChunkReferenceContext = z.infer<
  typeof legalSourceChunkReferenceContextSchema
>;

export const legalSourceChunkViewSchema = z.strictObject({
  id: z.string(),
  locator: z.string(),
  content: z.string(),
  contentSha256: z.string(),
  hierarchy: z.record(z.string(), z.unknown()),
  legalEffectStatus: z.enum(
    Object.values(LEGAL_SOURCE_CHUNK_STATUSES) as [
      LegalSourceChunkStatus,
      ...LegalSourceChunkStatus[],
    ],
  ),
  legalStatusSourceRef: z.string().nullable(),
  pageStart: z.number().int().nullable(),
  pageEnd: z.number().int().nullable(),
  referenceContext: z.array(legalSourceChunkReferenceContextSchema).optional(),
});

export const legalSourceChunkPageSchema = z.strictObject({
  items: z.array(legalSourceChunkViewSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type LegalSourceChunkPage = z.infer<typeof legalSourceChunkPageSchema>;

/** Public view of the active Legal Source Version, named by its version label. */
export const activeLegalLibrarySchema = z.strictObject({
  versionId: z.string(),
  version: z.string(),
  activatedAt: z.string().nullable(),
  documents: z.array(
    z.strictObject({
      id: z.string(),
      documentId: z.string(),
      title: z.string(),
      sourceUrl: z.string(),
      sourceEffectStatus: z.string(),
      effectiveDate: z.string().nullable(),
      chunkCount: z.number().int(),
      mediaType: z.string().nullable(),
      hasOriginal: z.boolean(),
    }),
  ),
});
export type ActiveLegalLibrary = z.infer<typeof activeLegalLibrarySchema>;

export const legalSourceExtractionGapSchema = z.strictObject({
  kind: z.enum(LEGAL_SOURCE_EXTRACTION_GAP_KINDS),
  page: z.number().int().positive().nullable(),
});
export type LegalSourceExtractionGap = z.infer<
  typeof legalSourceExtractionGapSchema
>;

/** Worker -> API: what the ingestion runtime produced for one document. */
export const legalSourceIngestionResultSchema = z.discriminatedUnion(
  "outcome",
  [
    z.strictObject({
      outcome: z.literal(LEGAL_SOURCE_INGESTION_OUTCOMES.READY),
      attempt: z.number().int().min(1),
      extraction: z.strictObject({
        tool: z.string(),
        toolVersion: z.string(),
        structureProfile: z.string(),
        pageCount: z.number().int().nullable(),
        textSha256: sha256Schema,
        characterCount: z.number().int().min(1),
        /** Size of source text before the first recognized heading; the immutable extracted pages retain it even when it has no legal chunk locator. */
        frontMatterCharacters: z.number().int().min(0).optional(),
        /** Immutable extracted text for parser rebuilds, including front matter and page boundaries. */
        pages: z.array(z.string().max(8000000)).min(1).max(3000).optional(),
        /**
         * What was detected but not extracted. Absent on extractions made before gap detection existed; an empty
         * array means "checked, nothing missing".
         */
        gaps: z.array(legalSourceExtractionGapSchema).max(3100).optional(),
      }),
      chunks: z
        .array(
          z.strictObject({
            locator: z.string().min(1).max(300),
            content: z.string().min(1),
            contentSha256: sha256Schema,
            hierarchy: z.record(z.string(), z.unknown()),
            pageStart: z.number().int().nullable(),
            pageEnd: z.number().int().nullable(),
          }),
        )
        .min(1)
        .max(20000),
    }),
    z.strictObject({
      outcome: z.literal(LEGAL_SOURCE_INGESTION_OUTCOMES.FAILED),
      attempt: z.number().int().min(1),
      failureCode: z.enum(
        Object.values(LEGAL_SOURCE_DOCUMENT_FAILURE_CODES) as [
          LegalSourceDocumentFailureCode,
          ...LegalSourceDocumentFailureCode[],
        ],
      ),
    }),
  ],
);
export type LegalSourceIngestionResult = z.infer<
  typeof legalSourceIngestionResultSchema
>;
