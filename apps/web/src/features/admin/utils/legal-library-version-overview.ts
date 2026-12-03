import {
  LEGAL_LIBRARY_VERSION_LABEL_PREFIX,
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  type LegalLibraryVersionList,
  type LegalSourceVersionSummary,
} from "@lcsp/contracts/legal-source";

import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "../config/legal-library-version.config";
import type {
  LegalLibraryCatalogSourceOption,
  LegalLibraryStartVersionBases,
  LegalLibraryVersionOverview,
} from "../types/legal-library-version.types";
import { shortVersionLabel } from "./legal-source-version-label";

export { LEGAL_LIBRARY_VERSION_LIST_HREF };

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
 *   prefix, so the Admin sees `v3` rather than `legal-library.v3` or `<slug>.v3`.
 * Business rules:
 * - Labels are kept unchanged in storage; versions created by the old source-scoped flow are
 *   labelled `<slug>.v<N>`, and the source slug must never be displayed.
 * - Strip the canonical legal-library prefix, or any prefix before a terminal `v<N>`; labels
 *   without a terminal `v<N>` (such as `1.0`) are shown unchanged.
 * Execution flow:
 * 1. Delegate to the shared short-label formatter with the library prefix; its fallback
 *   extracts a terminal `v<N>` after any other prefix.
 * Failure cases:
 * - A label without a recognizable prefix or terminal version is returned as stored.
 * Side effects:
 * - Pure display formatting.
 */
export function legalLibraryVersionLabel(version: string): string {
  return shortVersionLabel(version, LEGAL_LIBRARY_VERSION_LABEL_PREFIX);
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
 * Business purpose: Offer the Legal Source Version of the single legal library that a new rule
 *   catalog or a provision import should be pinned to, without showing any source name.
 * Business rules:
 * - The legal library has one version line, so exactly one version is offered: the ACTIVE
 *   version, or, when none is active, the newest version by creation time.
 * - The option is shown by its short version label; the stored label is kept to suggest the
 *   catalog version name.
 * Execution flow:
 * 1. Project the list newest first and pick its active version.
 * 2. Fall back to the newest version when no version is active.
 * 3. Return that version as the single option, or no option when the library has no versions.
 * Failure cases:
 * - An empty library yields no option, so the caller keeps its "choose a source" placeholder.
 * Side effects:
 * - Pure projection of an already validated server list; no requests or cache writes.
 */
export function legalLibraryCatalogSourceOptions(
  list: LegalLibraryVersionList,
): LegalLibraryCatalogSourceOption[] {
  const overview = projectLegalLibraryVersions(list);
  const version = overview.activeVersion ?? overview.versions[0];
  if (!version) return [];
  return [
    {
      versionId: version.id,
      displayName: legalLibraryVersionLabel(version.version),
      versionName: version.version,
    },
  ];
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
