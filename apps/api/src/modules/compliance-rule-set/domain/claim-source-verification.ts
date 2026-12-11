import type {
  ClaimSourceVerification,
  LegalSemanticGraph,
} from "@lcsp/contracts/compliance-rule-set";
import {
  LEGAL_SOURCE_CHUNK_STATUSES as STATUS,
  type LegalDocumentNode,
} from "@lcsp/contracts/legal-source";
import { structuralHash } from "../../legal-source/domain/document-graph.js";
import { sha256Hex } from "./compliance-rule-set-integrity.validator.js";
import {
  effectiveSourceStatus,
  sourceSupportFailures,
} from "./source-completeness.js";

export type PinnedClaimNode = Pick<
  LegalDocumentNode,
  | "nodeId"
  | "legalSourceVersionId"
  | "documentId"
  | "structuralPath"
  | "content"
  | "contentFingerprint"
  | "legalEffectStatus"
> & { materializationId: string; legalStatusSourceRefs: unknown };

/**
 * Business purpose: Revalidate every source node and exact source-support span used by persisted claims.
 *
 * Business rules:
 * - Use only nodes loaded from the graph's exact immutable source version and materialization.
 * - Recompute normalized structural fingerprint, node identity and raw UTF-8 hash; the
 *   source-support gate additionally rehashes the exact UTF-16 slices against committed hashes.
 * - Reapply the canonical dated legal-effect projection and require recorded provenance
 *   and EFFECTIVE status for relevant claims; invalid effect inputs fail closed.
 * - Historical V2 claims without spans cannot be represented as span-verified.
 * Execution flow:
 * 1. Index the pinned source nodes and verify their identities independently of claim metadata.
 * 2. Verify support spans and effect target bindings using the existing source gate.
 * 3. Project legal effect for each bound node and report issues for each relevant claim.
 * 4. Return compact, version-bound verification metadata without exporting source text.
 * Failure cases:
 * - Missing/duplicate/foreign nodes, changed hashes, invalid spans and unresolved or non-current
 *   source effect produce explicit blocking issues instead of verified authority.
 * Side effects:
 * - None: computes a read-only receipt; does not mutate the graph, law or assessment.
 */
export function verifyClaimSources(
  ruleSetVersionId: string,
  graph: LegalSemanticGraph,
  rows: readonly PinnedClaimNode[],
): ClaimSourceVerification {
  const nodes = new Map<string, PinnedClaimNode>();
  const duplicates = new Set<string>();
  for (const node of rows) {
    if (nodes.has(node.nodeId)) duplicates.add(node.nodeId);
    nodes.set(node.nodeId, node);
  }
  const verified = new Map(
    [...nodes].map(([id, node]) => {
      const fingerprint = structuralHash(
        node.content.normalize("NFC").replace(/\s+/gu, " ").trim(),
      );
      const identity = structuralHash([
        graph.legalSourceVersionId,
        node.documentId,
        node.structuralPath,
        fingerprint,
      ]);
      return [
        id,
        {
          valid:
            !duplicates.has(id) &&
            node.materializationId === graph.materializationId &&
            node.legalSourceVersionId === graph.legalSourceVersionId &&
            node.contentFingerprint === fingerprint &&
            identity === id,
          fingerprint,
          rawHash: sha256Hex(node.content),
        },
      ] as const;
    }),
  );
  // Only effect claims participate in the existing effect projection; unrelated
  // normative claims cannot change a node's status.
  const effectClaims = graph.claims.filter(
    (claim) => claim.semanticFrame?.legalEffect,
  );
  const effectGraph = { ...graph, claims: effectClaims };
  const source = { nodes: [...nodes.values()] };
  const effectIssues: string[] = [];
  const claims = graph.claims.map((claim) => {
    const issues: string[] = [];
    const boundIds = new Set(claim.sourceNodeIds);
    const targetIds = (claim.semanticFrame?.legalEffect?.targets ?? []).map(
      (target) => target.nodeId,
    );
    if (
      claim.legalSourceVersionId !== graph.legalSourceVersionId ||
      !boundIds.size ||
      boundIds.size !== claim.sourceNodeIds.length
    ) {
      issues.push("INVALID_CLAIM_SOURCE_BINDING");
    }
    for (const id of [...boundIds, ...targetIds]) {
      if (!verified.get(id)?.valid)
        issues.push("SOURCE_NODE_IDENTITY_MISMATCH");
    }
    const supportNodes = [...new Set([...boundIds, ...targetIds])].flatMap(
      (id) => (nodes.has(id) ? [nodes.get(id)!] : []),
    );
    const spanFailures =
      graph.contractVersion === "LEGAL_GRAPH_V3" || claim.sourceSupport
        ? sourceSupportFailures(claim, { nodes: supportNodes })
        : [];
    issues.push(...spanFailures);
    const spanVerified =
      Boolean(claim.sourceSupport?.length) &&
      !spanFailures.length &&
      [...boundIds].every((id) => verified.get(id)?.valid);
    const nodeReceipts = [...boundIds].sort().flatMap((id) => {
      const node = nodes.get(id);
      const check = verified.get(id);
      if (!node || !check?.valid) return [];
      const refs =
        Array.isArray(node.legalStatusSourceRefs) &&
        node.legalStatusSourceRefs.every(
          (ref): ref is string =>
            typeof ref === "string" && Boolean(ref.trim()),
        )
          ? node.legalStatusSourceRefs
          : [];
      const effectiveStatus = effectiveSourceStatus(
        source,
        effectGraph,
        id,
        claim.sourceNodeIds,
      );
      if (claim.state === "RELEVANT" || claim.semanticFrame?.legalEffect) {
        if (effectiveStatus !== STATUS.EFFECTIVE) {
          issues.push("CLAIM_SOURCE_NOT_EFFECTIVE:" + effectiveStatus);
        }
        if (!refs.length) issues.push("SOURCE_STATUS_PROVENANCE_MISSING");
      }
      return [
        {
          nodeId: id,
          documentId: node.documentId,
          structuralPath: node.structuralPath,
          contentFingerprint: check.fingerprint,
          contentSha256: check.rawHash,
          recordedEffectStatus: node.legalEffectStatus,
          effectiveStatus,
          legalStatusSourceRefs: refs,
        },
      ];
    });
    if (claim.semanticFrame?.legalEffect && (issues.length || !spanVerified)) {
      effectIssues.push("UNVERIFIED_LEGAL_EFFECT_CLAIM:" + claim.claimId);
    }
    return {
      claimId: claim.claimId,
      issues: [...new Set(issues)].sort(),
      spanVerified,
      nodes: nodeReceipts,
    };
  });
  return {
    ruleSetVersionId,
    legalSourceVersionId: graph.legalSourceVersionId,
    materializationId: graph.materializationId,
    targetDate: graph.targetDate ?? null,
    effectIssues: [...new Set(effectIssues)].sort(),
    claims,
  };
}
