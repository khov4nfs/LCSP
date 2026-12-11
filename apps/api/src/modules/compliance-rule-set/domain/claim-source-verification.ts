import {
  COMPLIANCE_RULE_SET_FAILURE_CODES,
  LEGAL_EFFECT_KINDS,
  type ClaimSourceVerification,
  type LegalSemanticGraph,
} from "@lcsp/contracts/compliance-rule-set";
import {
  LEGAL_SOURCE_CHUNK_STATUSES as STATUS,
  type LegalDocumentNode,
} from "@lcsp/contracts/legal-source";
import {
  isRetrievalOnlyStructure,
  structuralHash,
} from "../../legal-source/domain/document-graph.js";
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
  | "nodeType"
  | "label"
  | "title"
> & {
  materializationId: string;
  legalStatusSourceRefs: unknown;
  _count: { children: number };
  retrievalUnits: readonly {
    unitId: string;
    materializationId: string;
    legalSourceVersionId: string;
    legalDocumentNodeId: string;
    ordinal: number;
    contentStart: number;
    contentEnd: number;
    content: string;
    contentSha256: string;
  }[];
};

type RawContentVerification =
  ClaimSourceVerification["claims"][number]["nodes"][number]["rawContentVerification"];

/**
 * Business purpose: Reverify complete unnormalized source text against committed retrieval-window hashes.
 *
 * Business rules:
 * - Each window belongs to the same pinned node and must cover an exact contiguous UTF-16 range.
 * - Recompute the raw UTF-8 digest and canonical unit identity; normalized node identity alone
 *   cannot prove byte-for-byte preservation outside a claim's supported span.
 * - Heading-only structural nodes legitimately have no retrieval windows. Historical V2 absence
 *   is explicit, never represented as full raw verification.
 * Execution flow:
 * 1. Distinguish intentionally omitted structural windows from missing substantive windows.
 * 2. Validate sorted window ordinals, pins, offsets, content, hashes and identities.
 * 3. Confirm coverage extends from offset zero to the end of the original node.
 * Failure cases:
 * - Missing required windows or any corrupted, foreign, duplicated, incomplete or reordered
 *   window yields a typed nonverified state instead of accepting the node's raw content.
 * Side effects:
 * - None: read-only comparison of persisted source metadata and text.
 */
function verifyRawContent(
  node: PinnedClaimNode,
  graph: LegalSemanticGraph,
): RawContentVerification {
  if (!node.retrievalUnits.length) {
    if (
      !node.content.length ||
      isRetrievalOnlyStructure(node, node._count.children > 0)
    ) {
      return "STRUCTURAL_IDENTITY_ONLY";
    }
    return graph.contractVersion === "LEGAL_GRAPH_V3"
      ? "RAW_WINDOWS_MISSING"
      : "HISTORICAL_WINDOWS_UNAVAILABLE";
  }
  const units = [...node.retrievalUnits].sort((a, b) => a.ordinal - b.ordinal);
  let offset = 0;
  for (const [ordinal, unit] of units.entries()) {
    const digest = sha256Hex(unit.content);
    if (
      unit.ordinal !== ordinal ||
      unit.materializationId !== graph.materializationId ||
      unit.legalSourceVersionId !== graph.legalSourceVersionId ||
      unit.legalDocumentNodeId !== node.nodeId ||
      unit.contentStart !== offset ||
      !Number.isInteger(unit.contentEnd) ||
      unit.contentEnd <= offset ||
      unit.contentEnd > node.content.length ||
      unit.content !== node.content.slice(offset, unit.contentEnd) ||
      digest !== unit.contentSha256 ||
      structuralHash([node.nodeId, ordinal, digest]) !== unit.unitId
    ) {
      return "RAW_WINDOWS_MISMATCH";
    }
    offset = unit.contentEnd;
  }
  return offset === node.content.length
    ? "RAW_WINDOWS_VERIFIED"
    : "RAW_WINDOWS_MISMATCH";
}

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
          rawContentVerification: verifyRawContent(node, graph),
        },
      ] as const;
    }),
  );
  // Only effect claims participate in the existing effect projection; unrelated
  // normative claims cannot change a node's status.
  const effectClaims = graph.claims.filter(
    (claim) =>
      claim.semanticFrame?.legalEffect &&
      claim.semanticFrame.legalEffect.kind !== LEGAL_EFFECT_KINDS.REFERENCES,
  );
  const effectClaimIds = new Set(effectClaims.map((claim) => claim.claimId));
  const effectGraph = { ...graph, claims: effectClaims };
  const source = { nodes: [...nodes.values()] };
  const effectIssues: string[] =
    effectClaims.length && !graph.targetDate
      ? ["LEGAL_EFFECT_TARGET_DATE_UNAVAILABLE"]
      : [];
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
      const check = verified.get(id);
      if (!check?.valid) issues.push("SOURCE_NODE_IDENTITY_MISMATCH");
      if (
        check?.rawContentVerification === "RAW_WINDOWS_MISSING" ||
        check?.rawContentVerification === "RAW_WINDOWS_MISMATCH"
      ) {
        issues.push("SOURCE_NODE_" + check.rawContentVerification);
      }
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
      if (claim.state === "RELEVANT" || effectClaimIds.has(claim.claimId)) {
        if (effectiveStatus !== STATUS.EFFECTIVE) {
          issues.push("CLAIM_SOURCE_NOT_EFFECTIVE:" + effectiveStatus);
        }
        if (!refs.length)
          issues.push(
            COMPLIANCE_RULE_SET_FAILURE_CODES.SOURCE_STATUS_PROVENANCE_MISSING,
          );
      }
      return [
        {
          nodeId: id,
          documentId: node.documentId,
          structuralPath: node.structuralPath,
          contentFingerprint: check.fingerprint,
          contentSha256: check.rawHash,
          rawContentVerification: check.rawContentVerification,
          recordedEffectStatus: node.legalEffectStatus,
          effectiveStatus,
          legalStatusSourceRefs: refs,
        },
      ];
    });
    if (effectClaimIds.has(claim.claimId) && (issues.length || !spanVerified)) {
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
