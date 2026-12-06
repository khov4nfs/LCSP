import {
  LEGAL_LIBRARY_VERSION_LABEL_PREFIX,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  type LegalLibraryVersionList,
  type LegalSourceVersionSummary,
} from "@lcsp/contracts/legal-source";
import { formatAppMessage } from "@/lib/i18n";

import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "../config/legal-library-version.config";
import type {
  LegalLibraryCatalogSourceOption,
  LegalLibraryStartVersionBases,
  LegalLibraryVersionOverview,
} from "../types/legal-library-version.types";
import { shortVersionLabel } from "./legal-source-version-label";

export { LEGAL_LIBRARY_VERSION_LIST_HREF };

/**
 * Business purpose: Supply the short source version suffix to surfaces that already have their own version label.
 * Business rules:
 * - Strip generated or legacy source prefixes and preserve other names.
 * Execution flow:
 * 1. Delegate to the short version formatter using the canonical library prefix.
 * Failure cases:
 * - Keep custom names when no version pattern is recognized.
 * Side effects:
 * - Pure display formatting.
 */
export function legalLibraryVersionLabel(version: string): string {
  return shortVersionLabel(version, LEGAL_LIBRARY_VERSION_LABEL_PREFIX);
}

/**
 * Business purpose: Build the Admin route of one Legal Source Version.
 * Business rules:
 * - Encode the server-issued identity so it cannot alter the route shape.
 * Execution flow:
 * 1. Append the encoded version identity to the version-list route.
 * Failure cases:
 * - None: an unknown identity yields a route that the version page reports as not found.
 * Side effects:
 * - Pure route construction.
 */
export function legalLibraryVersionHref(versionId: string): string {
  return `${LEGAL_LIBRARY_VERSION_LIST_HREF}/${encodeURIComponent(versionId)}`;
}

/**
 * Business purpose: Show a Legal Source Version label without any library or legacy source
 *   prefix, so the Admin sees the localized label for Version 3.
 * Business rules:
 * - Labels are kept unchanged in storage; versions created by the old source-scoped flow are
 *   labelled `<slug>.v<N>`, and the source slug must never be displayed.
 * - Strip the canonical legal-library prefix, or any prefix before a terminal `v<N>`; labels
 *   without a terminal `v<N>` (such as `1.0`) are shown unchanged.
 * Execution flow:
 * 1. Extract the terminal version suffix and format recognizable version numbers in the Admin's language.
 * Failure cases:
 * - A label without a recognizable prefix or terminal version is returned as stored.
 * Side effects:
 * - Pure display formatting.
 */
export function formatLegalLibraryVersionLabel(version: string): string {
  const shortLabel = legalLibraryVersionLabel(version);
  const number = shortLabel.match(/^v?(\d+(?:[._-]\d+)*)$/i)?.[1];
  // Preserve custom historical names and localize generated library versions.
  return number
    ? formatAppMessage("common.ui.numberedVersion", { version: number })
    : shortLabel;
}

/**
 * Business purpose: Decide what the Admin version list shows and whether a new draft of the
 *   single legal library may be started from it.
 * Business rules:
 * - Versions are shown newest first by creation time; equal times keep the server order.
 * - At most one draft may be open: when the server reports canCreateVersion false, starting a
 *   version is blocked and the Admin is sent to the open draft instead.
 * - The server's canCreateVersion and openDraftVersionId are authoritative; the client never
 *   enables draft creation on its own.
 * Execution flow:
 * 1. Sort the summaries newest first.
 * 2. Pick the active and open draft versions; the first (newest) version is the default draft base.
 * 3. Expose the open-draft route only when draft creation is blocked and the draft is known.
 * Failure cases:
 * - An openDraftVersionId missing from the items still yields its route, so the Admin can reach
 *   the draft; no open draft and no permission leaves no draft link.
 * Side effects:
 * - Pure projection of an already validated server list; no requests or cache writes.
 */
export function projectLegalLibraryVersions(
  list: LegalLibraryVersionList,
): LegalLibraryVersionOverview {
  const versions = list.items
    .map((version, index) => ({ version, index }))
    .sort(
      (left, right) =>
        Date.parse(right.version.createdAt) -
          Date.parse(left.version.createdAt) || left.index - right.index,
    )
    .map(({ version }) => version);
  const openDraftVersion = list.openDraftVersionId
    ? (versions.find((version) => version.id === list.openDraftVersionId) ??
      null)
    : null;
  return {
    versions,
    activeVersion:
      versions.find(
        (version) => version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
      ) ?? null,
    openDraftVersion,
    openDraftHref:
      !list.canCreateVersion && list.openDraftVersionId
        ? legalLibraryVersionHref(list.openDraftVersionId)
        : null,
    canStartVersion: list.canCreateVersion,
  };
}

/**
 * Business purpose: Offer source versions an Admin can pin a new rule catalog to.
 * Business rules:
 * - Retired versions cannot seed new catalogs. The Admin can choose a draft or published version.
 * - Prefer the active version by default; the server checks document and index readiness.
 * Execution flow:
 * 1. Project the list newest first and put the active version first when present.
 * 2. Return each non-retired version with its short label and stored name.
 * Failure cases:
 * - An empty library yields no option, so the caller keeps its "choose a source" placeholder.
 * Side effects:
 * - Pure projection of an already validated server list; no requests or cache writes.
 */
export function legalLibraryCatalogSourceOptions(
  list: LegalLibraryVersionList,
): LegalLibraryCatalogSourceOption[] {
  const overview = projectLegalLibraryVersions(list);
  // Keep the active default while exposing other library versions as explicit choices.
  return [
    ...(overview.activeVersion ? [overview.activeVersion] : []),
    ...overview.versions.filter(
      ({ id, status }) =>
        id !== overview.activeVersion?.id &&
        status !== LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid,
    ),
  ].map((version) => ({
    versionId: version.id,
    displayName: formatLegalLibraryVersionLabel(version.version),
    versionName: version.version,
  }));
}

const ELIGIBLE_BASE_STATUSES: ReadonlySet<string> = new Set([
  LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
  LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded,
]);

/**
 * Business purpose: Tell the Admin which earlier version a new draft of the single legal library
 *   will copy, so the start dialog never promises something other than what the server does.
 * Business rules:
 * - Only ACTIVE and SUPERSEDED versions are eligible bases; DRAFT is unfinished work and INVALID
 *   is known-bad, so neither is offered.
 * - The default base mirrors the server policy for a request without a base: the ACTIVE version,
 *   else the newest SUPERSEDED version by creation time. The dialog submits no base for it and
 *   lets the server decide.
 * - Every other eligible version stays selectable as an explicit base, newest first.
 * Execution flow:
 * 1. Keep the eligible versions, newest first by creation time (equal times keep input order).
 * 2. Pick the ACTIVE version, or else the first (newest) SUPERSEDED version, as the default base.
 * 3. Offer the remaining eligible versions as explicit bases.
 * Failure cases:
 * - No eligible version yields no default and no explicit bases: the draft starts empty and the
 *   dialog shows no base choice.
 * Side effects:
 * - Pure projection of an already validated server list; no requests or cache writes.
 */
export function projectLegalLibraryStartVersionBases(
  versions: readonly LegalSourceVersionSummary[],
): LegalLibraryStartVersionBases {
  const eligible = versions
    .map((version, index) => ({ version, index }))
    .filter(({ version }) => ELIGIBLE_BASE_STATUSES.has(version.status))
    .sort(
      (left, right) =>
        Date.parse(right.version.createdAt) -
          Date.parse(left.version.createdAt) || left.index - right.index,
    )
    .map(({ version }) => version);
  const defaultBase =
    eligible.find(
      (version) => version.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
    ) ??
    eligible[0] ??
    null;
  return {
    defaultBase,
    explicitBases: eligible.filter((version) => version !== defaultBase),
  };
}
