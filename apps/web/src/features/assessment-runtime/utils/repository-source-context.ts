import {
  ASSESSMENT_EVIDENCE_TYPES,
  type AssessmentRepositorySetup,
  type RepositoryDocumentEvidencePayload,
} from "@lcsp/contracts/assessment-domain";
import {
  buildRepositorySourceLink,
  type CredentialProvider,
} from "@lcsp/contracts/github-integration";

export interface LiveEvidenceSourceContext {
  provider: CredentialProvider;
  canonicalRepositoryUrl: string;
  commitSha: string;
  snapshotId?: string;
}

/**
 * Business purpose: Validate one repository connection and snapshot pair before deriving external source links.
 * Business rules:
 * - Connection and snapshot must agree on assessmentId, connectionId, provider, and repositoryFullName.
 * - Requires a valid canonicalRepositoryUrl; incomplete provenance fails closed to null.
 * Execution flow:
 * 1. Verify canonicalRepositoryUrl and non-null snapshot.
 * 2. Check all identity and association fields match.
 * 3. Return the canonical LiveEvidenceSourceContext or null.
 * Failure cases:
 * - Any missing or mismatched field returns null without throwing.
 * Side effects:
 * - None; pure validator.
 */
function buildValidatedSourceContext(params: {
  assessmentId: string;
  connection: AssessmentRepositorySetup["connection"];
  snapshot: AssessmentRepositorySetup["snapshot"];
}): LiveEvidenceSourceContext | null {
  const { assessmentId, connection, snapshot } = params;
  if (
    !connection?.canonicalRepositoryUrl ||
    !snapshot ||
    snapshot.assessmentId !== assessmentId ||
    snapshot.connectionId !== connection.connectionId ||
    snapshot.provider !== connection.provider ||
    snapshot.repositoryFullName !== connection.repositoryFullName
  ) {
    return null;
  }
  return {
    provider: connection.provider,
    canonicalRepositoryUrl: connection.canonicalRepositoryUrl,
    commitSha: snapshot.commitSha,
    snapshotId: snapshot.id,
  };
}

/**
 * Business purpose: Bind live evidence links to the primary active repository snapshot shown by the assessment setup API.
 * Business rules:
 * - Connection and snapshot must agree on provider, repository, connection ID, assessment, and pinned commit.
 * Execution flow:
 * 1. Read the primary setup connection and snapshot.
 * 2. Validate via `buildValidatedSourceContext`.
 * Failure cases:
 * - Missing or contradictory setup metadata returns null while preserving the internal evidence view.
 * Side effects:
 * - Pure projection of fetched setup data.
 */
export function resolveLiveEvidenceSourceContext(
  setup: AssessmentRepositorySetup | null | undefined,
): LiveEvidenceSourceContext | null {
  if (!setup) return null;
  return buildValidatedSourceContext({
    assessmentId: setup.assessmentId,
    connection: setup.connection,
    snapshot: setup.snapshot,
  });
}

/**
 * Business purpose: Index validated repository source contexts by repositoryKey for multi-repository assessment runs.
 * Business rules:
 * - Each repository entry is validated independently against its own connection and snapshot.
 * - Entries without a repositoryKey or valid provenance are omitted rather than guessing.
 * Execution flow:
 * 1. Iterate `setup.repositories`.
 * 2. Validate each entry and store under `entry.repositoryKey`.
 * Failure cases:
 * - Missing setup or empty repository list returns an empty Map.
 * Side effects:
 * - None; pure map builder.
 */
export function resolveSourceContextsByKey(
  setup: AssessmentRepositorySetup | null | undefined,
): ReadonlyMap<string, LiveEvidenceSourceContext> {
  const contexts = new Map<string, LiveEvidenceSourceContext>();
  if (!setup?.repositories?.length) return contexts;
  for (const entry of setup.repositories) {
    if (!entry.repositoryKey) continue;
    const validated = buildValidatedSourceContext({
      assessmentId: setup.assessmentId,
      connection: entry.connection,
      snapshot: entry.snapshot,
    });
    if (validated) {
      contexts.set(entry.repositoryKey, validated);
    }
  }
  return contexts;
}

/**
 * Business purpose: Pick the exact validated source context for a single evidence item across single-repo and multi-repo runs.
 * Business rules:
 * - Prefers exact `repositoryKey` match in `sourceContextsByKey`.
 * - Falls back to the sole multi-repo entry when `repositoryKey` is null, or `primarySourceContext`.
 * Execution flow:
 * 1. Look up `repositoryKey` in `sourceContextsByKey` if provided.
 * 2. Fall back to single entry in `sourceContextsByKey` or `primarySourceContext`.
 * Failure cases:
 * - Returns null when no validated context exists for the item.
 * Side effects:
 * - None; pure lookup.
 */
export function resolveSourceContextForEvidence(params: {
  repositoryKey?: string | null;
  primarySourceContext?: LiveEvidenceSourceContext | null;
  sourceContextsByKey?: ReadonlyMap<string, LiveEvidenceSourceContext> | null;
}): LiveEvidenceSourceContext | null {
  const { repositoryKey, primarySourceContext, sourceContextsByKey } = params;
  if (repositoryKey && sourceContextsByKey?.has(repositoryKey)) {
    return sourceContextsByKey.get(repositoryKey) ?? null;
  }
  if (!repositoryKey && sourceContextsByKey && sourceContextsByKey.size === 1) {
    return sourceContextsByKey.values().next().value ?? null;
  }
  return primarySourceContext ?? null;
}

/**
 * Business purpose: Derive a validated external repository link for an evidence item when all provenance pins agree.
 * Business rules:
 * - Allows repository-source items when `repositoryCommit` is absent or matches `sourceContext.commitSha`.
 * - Allows repository-document items only when `snapshotId` and `commitSha` match the pinned snapshot.
 * - Uses the shared `buildRepositorySourceLink` validator so unsafe paths fail closed to null.
 * Execution flow:
 * 1. Check item type, path, and pinned commit/snapshot agreement.
 * 2. Delegate URL construction to `buildRepositorySourceLink`.
 * Failure cases:
 * - Mismatched commits/snapshots or unsafe paths return null.
 * Side effects:
 * - None; pure URL builder.
 */
export function buildEvidenceSourceLink(
  item: {
    type?: string;
    path?: string | null;
    startLine?: number | null;
    endLine?: number | null;
    repositoryCommit?: string | null;
    documentProvenance?: RepositoryDocumentEvidencePayload | null;
  },
  sourceContext: LiveEvidenceSourceContext | null | undefined,
): string | null {
  if (!item.path || !sourceContext) return null;
  const isSource = item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE;
  const isDocument =
    item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT;
  const document = item.documentProvenance;
  const commitMatches =
    !item.repositoryCommit || item.repositoryCommit === sourceContext.commitSha;

  if (!commitMatches) return null;
  if (
    !isSource &&
    !(
      isDocument &&
      document &&
      sourceContext.snapshotId === document.snapshotId &&
      sourceContext.commitSha === item.repositoryCommit
    )
  ) {
    return null;
  }

  return buildRepositorySourceLink({
    ...sourceContext,
    path: item.path,
    startLine: item.startLine ?? null,
    endLine: item.endLine ?? null,
  });
}
