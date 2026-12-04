import type { LegalSourceVersionSummary } from "@lcsp/contracts/legal-source";

/** Display projection of the single legal library's version list for the Admin list page. */
export type LegalLibraryVersionOverview = {
  /** Every version, newest first. */
  versions: LegalSourceVersionSummary[];
  activeVersion: LegalSourceVersionSummary | null;
  openDraftVersion: LegalSourceVersionSummary | null;
  /** Route of the open draft, present only when starting a new draft is blocked by it. */
  openDraftHref: string | null;
  canStartVersion: boolean;
};

/** One Legal Source Version a rule catalog or provision import can be pinned to. */
export type LegalLibraryCatalogSourceOption = {
  versionId: string;
  /** Short version label shown to the Admin; never a source name. */
  displayName: string;
  /** Stored version label, used to suggest the catalog version name. */
  versionName: string;
};

/**
 * Base choices for a new draft of the single legal library, matching the server's base policy.
 */
export type LegalLibraryStartVersionBases = {
  /**
   * Version the server copies when the request names no base (the ACTIVE version, else the
   * newest SUPERSEDED one); null when no eligible base exists and the draft starts empty.
   */
  defaultBase: LegalSourceVersionSummary | null;
  /** Other ACTIVE or SUPERSEDED versions an Admin may name explicitly, newest first. */
  explicitBases: LegalSourceVersionSummary[];
};

export type LegalSourceStartVersionDialogProps = {
  /** Every version of the library; only ACTIVE and SUPERSEDED versions are offered as bases. */
  versions: LegalSourceVersionSummary[];
  canCreateVersion: boolean;
  triggerLabelKey?: string;
};
