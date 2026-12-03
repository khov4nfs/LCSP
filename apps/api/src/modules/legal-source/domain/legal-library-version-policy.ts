import {
  LEGAL_LIBRARY_VERSION_LABEL_PREFIX,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  type LegalSourceLifecycleStatus,
} from "@lcsp/contracts/legal-source";

/**
 * Business purpose: Choose which existing version of the single legal library a new draft is based on by
 * default, so an administrator starts from the version the platform relies on (or last relied on) and no
 * curated legal content is dropped silently.
 *
 * Business rules:
 * - Only ACTIVE and SUPERSEDED versions are eligible bases; DRAFT is unfinished work and INVALID is known-bad.
 * - An ACTIVE version always wins over any SUPERSEDED one, however much newer the SUPERSEDED one is.
 * - Among SUPERSEDED versions the newest by creation time wins; the outcome never depends on input order.
 *
 * Execution flow:
 * 1. Return the ACTIVE version when one exists.
 * 2. Otherwise return the SUPERSEDED version with the latest creation time.
 * 3. Otherwise report that there is no suitable base.
 *
 * Failure cases:
 * - Nothing is thrown; an empty library or one holding only DRAFT or INVALID versions yields null and the
 *   caller starts an empty draft.
 *
 * Side effects:
 * - None: pure and read-only, the supplied versions are not mutated.
 */
export function chooseDefaultBaseVersionId(
  versions: ReadonlyArray<{
    id: string;
    status: LegalSourceLifecycleStatus;
    createdAt: Date;
  }>,
): string | null {
  const activeVersion = versions.find(
    (version) => version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
  );
  if (activeVersion) {
    return activeVersion.id;
  }

  let newestSuperseded: { id: string; createdAt: Date } | null = null;
  for (const version of versions) {
    if (
      version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded &&
      (newestSuperseded === null ||
        version.createdAt.getTime() > newestSuperseded.createdAt.getTime())
    ) {
      newestSuperseded = version;
    }
  }
  return newestSuperseded?.id ?? null;
}

/**
 * Business purpose: Produce the label of a new draft version of the single legal library, so every version has
 * a unique, predictable name (legal-library.v<N>) that administrators and audit trails can cite.
 *
 * Business rules:
 * - The label is the shared library prefix, a dot, "v" and an ordinal.
 * - A label already used by an existing version is skipped; a label freed by a discarded draft can be issued again, so the version id, not the label, identifies a version in audit history.
 * - Ordinals are searched upward from the requested start, so the first free label at or after it is chosen.
 *
 * Execution flow:
 * 1. Build the label for the starting ordinal.
 * 2. Ask the caller whether that label is already taken.
 * 3. If taken, advance to the next ordinal and repeat; otherwise return the label.
 *
 * Failure cases:
 * - Nothing is thrown; the search keeps advancing, so the caller's availability check must eventually accept
 *   some label (a finite set of existing versions always does).
 *
 * Side effects:
 * - None: pure apart from the caller-supplied read-only availability check; nothing is persisted or reserved.
 */
export function nextLibraryVersionLabel(
  startOrdinal: number,
  isTaken: (label: string) => boolean,
): string {
  let ordinal = startOrdinal;
  let label = `${LEGAL_LIBRARY_VERSION_LABEL_PREFIX}.v${ordinal}`;
  while (isTaken(label)) {
    ordinal += 1;
    label = `${LEGAL_LIBRARY_VERSION_LABEL_PREFIX}.v${ordinal}`;
  }
  return label;
}
