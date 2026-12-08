import { Prisma, LegalEffectStatus } from "@prisma/client";
import {
  LEGAL_RULE_CATALOG_ERRORS as E,
  preparationRuleInputSchema,
  type PreparationRuleInput,
} from "@lcsp/contracts/legal-rule-catalog";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../assessment/domain/domain-ids.js";

export type CatalogClient = Prisma.TransactionClient;

// Selecting fresh draft inputs can build the same complete graph as Legal Source materialization.
export const DRAFT_PREPARATION_TRANSACTION = {
  maxWait: 10_000,
  timeout: 120_000,
} as const;

// Persisted run key namespace identifies model-free imports, including historical revisions.
export const IMPORTED_RULE_RUN_KEY_PREFIX = "imported-rule:";

/**
 * Business purpose: Fingerprint pinned rule inputs independently of their display order.
 * Business rules:
 * - Source hashes bind content; the snapshot retains exact content and all recorded hierarchy metadata. Legacy snapshots without metadata retain their original digest.
 * Execution flow:
 * 1. Canonicalize identity, revisions and citations
 * 2. Hash the serialization.
 * Failure cases:
 * - Invalid inputs must be rejected by their boundary schema first.
 * Side effects:
 * - Pure hashing, with no model or persistence access.
 */
export function preparationInputFingerprint(
  input: PreparationRuleInput,
): string {
  return sha256Hex(
    canonicalJson({
      ...input,
      citations: input.citations.map((ref) => ({
        chunkId: ref.chunkId,
        documentId: ref.documentId,
        locator: ref.locator,
        contentSha256: ref.contentSha256,
        // The hierarchy is part of new authoring identity, not mutable display prose.
        ...(ref.hierarchy !== undefined ? { hierarchy: ref.hierarchy } : {}),
      })),
    }),
  );
}

/**
 * Business purpose: Check current rule material without invalidating it when an unrelated catalog row changes.
 * Business rules:
 * - Verify the original stored fingerprint, preserving immutable snapshot and manifest integrity.
 * - Ignore catalogRevision in freshness comparison; when the current projection omits graph context, compare catalog material only after verifying the full stored fingerprint. Hydration checks the reference graph pin.
 * Execution flow:
 * 1. Parse and authenticate the stored snapshot against its original fingerprint.
 * 2. Compare the same material with the current catalog revision.
 * Failure cases:
 * - Invalid or tampered snapshots, changed rule material or source pins are stale.
 * Side effects:
 * - Pure comparison; no migration, rehashing or mutation of persisted results.
 */
export function matchesCurrentPreparationInput(
  stored: { inputSnapshot: unknown; inputFingerprint: string },
  current: PreparationRuleInput,
): boolean {
  const snapshot = preparationRuleInputSchema.safeParse(stored.inputSnapshot);
  if (
    !snapshot.success ||
    preparationInputFingerprint(snapshot.data) !== stored.inputFingerprint
  )
    return false;
  const { referenceContext, ...catalogMaterial } = snapshot.data;
  return (
    preparationInputFingerprint({
      ...catalogMaterial,
      catalogRevision: current.catalogRevision,
      ...(current.referenceContext !== undefined ? { referenceContext } : {}),
    }) === preparationInputFingerprint(current)
  );
}

/**
 * Business purpose: Determine whether a document chunk has an eligible legal effect status for catalog rules.
 * Business rules:
 * - Active law chunks (EFFECTIVE) and unreviewed newly ingested chunks (UNKNOWN) are eligible for citation.
 * - Explicitly repealed (REPEALED) and future/un-enacted (FUTURE) chunks are strictly ineligible.
 * Execution flow:
 * 1. Evaluate chunk legalEffectStatus against allowed active and unreviewed statuses.
 * Failure cases:
 * - None; pure predicate function.
 * Side effects:
 * - Pure predicate evaluation without persistence or I/O side effects.
 */
export function isEligibleLegalChunkStatus(status: LegalEffectStatus): boolean {
  return (
    status === LegalEffectStatus.EFFECTIVE ||
    status === LegalEffectStatus.UNKNOWN
  );
}

/**
 * Business purpose: Report a typed catalog rejection through the shared API envelope.
 * Business rules:
 * - Rejections never create catalog or model work.
 * Execution flow:
 * 1. Construct the requested problem and throw it.
 * Failure cases:
 * - Always rejects with the supplied HTTP status and canonical code.
 * Side effects:
 * - Throws a typed problem without accessing persistence or model providers.
 */
export function catalogFailure(
  code: (typeof E)[keyof typeof E],
  correlationId: string,
  status = 409,
): never {
  throw problemException(code, correlationId, { status });
}

/**
 * Business purpose: Verify that a previously pinned referenceContext remains valid when graph traversal expands to additional transitive hops.
 * Business rules:
 * - Both snapshots must share the exact `materializationId` of the pinned source graph.
 * - Every reference recorded in `pinned.references` must still exist identically in `current.references`.
 * Execution flow:
 * 1. Compare `materializationId`; return false immediately on mismatch.
 * 2. Index `current.references` by canonical JSON serialization.
 * 3. Verify every entry in `pinned.references` exists in the current index.
 * Failure cases:
 * - Different materialization IDs or modified/removed pinned references return false.
 * Side effects:
 * - Pure read-only comparison.
 */
export function isCompatibleReferenceContext(
  pinned: { materializationId: string; references: readonly unknown[] },
  current: { materializationId: string; references: readonly unknown[] },
): boolean {
  if (pinned.materializationId !== current.materializationId) return false;
  const currentSet = new Set(
    current.references.map((ref) => canonicalJson(ref)),
  );
  return pinned.references.every((ref) => currentSet.has(canonicalJson(ref)));
}
