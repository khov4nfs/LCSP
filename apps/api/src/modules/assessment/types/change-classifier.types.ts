import type { CodeChangeClass } from "@lcsp/contracts/assessment-domain";

/**
 * Per-file change kinds the classifier understands. GitHub's `copied`/`changed`
 * kinds are mapped by the caller (a copy is an addition, a type change is a
 * modification) so the classifier never has to guess.
 */
export const CLASSIFIABLE_FILE_STATUSES = {
  ADDED: "ADDED",
  REMOVED: "REMOVED",
  MODIFIED: "MODIFIED",
  RENAMED: "RENAMED",
} as const;
export type ClassifiableFileStatus =
  (typeof CLASSIFIABLE_FILE_STATUSES)[keyof typeof CLASSIFIABLE_FILE_STATUSES];

export interface ClassifiableFile {
  path: string;
  status: ClassifiableFileStatus;
  oldPath?: string;
  oldContent?: string;
  newContent?: string;
  /** False when the provider returned no patch (binary, too large, truncated). */
  patchAvailable: boolean;
}

export interface ClassifiedFile {
  path: string;
  changeClass: CodeChangeClass;
  reasons: string[];
}

/** Stable reason codes explaining why a file received its change class. */
export const CHANGE_CLASSIFICATION_REASONS = {
  PATH_INFRASTRUCTURE: "PATH_INFRASTRUCTURE",
  PATH_DEPENDENCY: "PATH_DEPENDENCY",
  PATH_CONFIGURATION: "PATH_CONFIGURATION",
  PATH_NON_EXECUTABLE: "PATH_NON_EXECUTABLE",
  FILE_ADDED: "FILE_ADDED",
  FILE_REMOVED: "FILE_REMOVED",
  RENAMED_IDENTICAL_BYTES: "RENAMED_IDENTICAL_BYTES",
  RENAMED_WITH_EDITS: "RENAMED_WITH_EDITS",
  RENAMED_CONTENT_UNAVAILABLE: "RENAMED_CONTENT_UNAVAILABLE",
  PATCH_UNAVAILABLE: "PATCH_UNAVAILABLE",
  CONTENT_UNAVAILABLE: "CONTENT_UNAVAILABLE",
  AST_EQUIVALENT: "AST_EQUIVALENT",
  BEHAVIOURAL_CHANGE: "BEHAVIOURAL_CHANGE",
} as const;
export type ChangeClassificationReason =
  (typeof CHANGE_CLASSIFICATION_REASONS)[keyof typeof CHANGE_CLASSIFICATION_REASONS];
