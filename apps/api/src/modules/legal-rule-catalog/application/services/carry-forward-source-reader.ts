import { LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES } from "@lcsp/contracts/legal-source";
import type { Prisma } from "@prisma/client";

import {
  provisionKey,
  type ProvisionWording,
} from "../../domain/carry-forward-classification.js";
import { citedNodeScope } from "../../../legal-source/application/services/cited-node-scope.js";
import type { LegalEffectiveProvisionService } from "../../../legal-source/application/services/legal-effective-provision.service.js";
import { legalTextFingerprints } from "./portable-import-resolution.js";

export interface DraftProvisionWording {
  /** Wording by `provisionKey`; a provision that is ambiguous in the source is left out so it is never proven unchanged. */
  wording: Map<string, ProvisionWording>;
  /** Provision key of every chunk read, so wording in force can be tied back to the provision. */
  keyByChunkId: Map<string, string>;
}

/**
 * Business purpose: Read the stored wording a draft Legal Source Version holds for the provisions that earlier
 * prepared rules cited, so each rule can be compared with the text it was prepared against.
 *
 * Business rules:
 * - A provision is identified by its document and locator in the draft source.
 * - Wording is reduced to layout-free fingerprints, the same way the import path recognises the same legal text.
 * - A provision that appears more than once in the draft source is ambiguous and is left out, so it is treated as
 *   missing and the rule is prepared again instead of being carried on a guess.
 *
 * Execution flow:
 * 1. Load the draft chunks of the requested documents and locators.
 * 2. Keep those matching a requested document and locator pair and fingerprint their content.
 * 3. Drop provisions that matched more than one chunk.
 *
 * Failure cases:
 * - Persistence errors propagate; a provision the draft lacks is simply absent from the result.
 *
 * Side effects:
 * - Read-only queries; nothing is written.
 */
export async function readDraftProvisionWording(
  tx: Prisma.TransactionClient,
  legalSourceVersionId: string,
  wanted: ReadonlyArray<{ documentId: string; locator: string }>,
): Promise<DraftProvisionWording> {
  const wantedKeys = new Set(
    wanted.map(({ documentId, locator }) => provisionKey(documentId, locator)),
  );
  const result: DraftProvisionWording = {
    wording: new Map(),
    keyByChunkId: new Map(),
  };
  if (wantedKeys.size === 0) return result;
  const chunks = await tx.legalDocumentChunk.findMany({
    where: {
      legalSourceVersionId,
      documentId: { in: [...new Set(wanted.map((item) => item.documentId))] },
      locator: { in: [...new Set(wanted.map((item) => item.locator))] },
    },
    select: { id: true, documentId: true, locator: true, content: true },
  });
  const ambiguous = new Set<string>();
  for (const chunk of chunks) {
    const key = provisionKey(chunk.documentId, chunk.locator);
    if (!wantedKeys.has(key)) continue;
    if (result.wording.has(key) || ambiguous.has(key)) {
      result.wording.delete(key);
      ambiguous.add(key);
      continue;
    }
    result.wording.set(key, {
      fingerprints: [...legalTextFingerprints(chunk.content)],
    });
    result.keyByChunkId.set(chunk.id, key);
  }
  return result;
}

/**
 * Business purpose: Find the provisions of a draft source whose wording in force differs from the published text
 * because a confirmed amendment applies, so a rule prepared on the unamended text is not carried over silently.
 *
 * Business rules:
 * - Confirmed amendments in force can modify wording. Other blocking effects on a cited node or its ancestry prevent reuse.
 * - A provision removed by an amendment has no wording in force, which is recorded as an empty list.
 * - A source without a document graph, or without this service, reports no amendments; the stored wording is then the wording in force.
 *
 * Execution flow:
 * 1. Resolve the draft's latest document graph and derive the changed provisions at the evaluation moment.
 * 2. Tie requested chunks to their nodes and ancestors in that graph.
 * 3. Fingerprint changed wording and flag provisions reached by a blocking issue.
 *
 * Failure cases:
 * - Persistence errors propagate. A blocking issue makes the cited wording unresolved, even if the original text matches.
 *
 * Side effects:
 * - Read-only queries and in-memory resolution; nothing is written.
 */
export async function readEffectiveProvisionWording(
  tx: Prisma.TransactionClient,
  service: LegalEffectiveProvisionService | undefined,
  legalSourceVersionId: string,
  keyByChunkId: ReadonlyMap<string, string>,
  evaluatedAt: Date,
): Promise<{ effective: Map<string, string[]>; unresolved: Set<string> }> {
  const effective = new Map<string, string[]>();
  const unresolved = new Set<string>();
  const result = { effective, unresolved };
  if (!service || keyByChunkId.size === 0) return result;
  const materialization = await tx.legalDocumentMaterialization.findFirst({
    where: { legalSourceVersionId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!materialization) return result;
  const resolution = await service.resolve(tx, {
    legalSourceVersionId,
    materializationId: materialization.id,
    evaluatedAt,
  });
  // Resolve the scope even when no text changed if a blocking issue might affect a citation.
  const blockedNodes = new Set(
    resolution.issues
      .filter(({ issue }) =>
        LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES.has(issue),
      )
      .map(({ targetNodeId }) => targetNodeId),
  );
  if (resolution.provisions.length === 0 && blockedNodes.size === 0)
    return result;
  const contentByNode = new Map(
    resolution.provisions.map((provision) => [
      provision.nodeId,
      provision.effectiveContent,
    ]),
  );
  const scopeByChunk = await citedNodeScope(tx, materialization.id, [
    ...keyByChunkId.keys(),
  ]);
  for (const [chunkId, key] of keyByChunkId) {
    const scope = scopeByChunk.get(chunkId);
    if (!scope) continue;
    if ([...scope.scopeNodeIds].some((nodeId) => blockedNodes.has(nodeId))) {
      unresolved.add(key);
    }
    for (const nodeId of scope.nodeIds) {
      const content = contentByNode.get(nodeId);
      if (content !== undefined) {
        effective.set(
          key,
          content === null ? [] : [...legalTextFingerprints(content)],
        );
      }
    }
  }
  return result;
}

/**
 * Business purpose: List every provision a source holds, so provisions that only the draft has can be reported.
 *
 * Business rules:
 * - A provision is identified by its document and locator; content is not needed to know it exists.
 *
 * Execution flow:
 * 1. Load the document and locator of every chunk of the source.
 * 2. Return them as provision keys.
 *
 * Failure cases:
 * - Persistence errors propagate.
 *
 * Side effects:
 * - Read-only query; nothing is written.
 */
export async function readProvisionKeys(
  tx: Prisma.TransactionClient,
  legalSourceVersionId: string,
): Promise<string[]> {
  const chunks = await tx.legalDocumentChunk.findMany({
    where: { legalSourceVersionId },
    select: { documentId: true, locator: true },
  });
  return chunks.map(({ documentId, locator }) =>
    provisionKey(documentId, locator),
  );
}
