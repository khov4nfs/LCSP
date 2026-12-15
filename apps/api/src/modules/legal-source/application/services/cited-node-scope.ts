import type { Prisma } from "@prisma/client";

interface CitedNodeScope {
  nodeIds: Set<string>;
  scopeNodeIds: Set<string>;
}

/**
 * Business purpose: Identify the legal nodes and ancestors whose effects can reach each cited chunk.
 * Business rules:
 * - A chunk and its ancestry must come from the same materialization. Siblings are outside its scope.
 * Execution flow:
 * 1. Read the mappings and parent links for the materialization.
 * 2. Follow parent links for each citation.
 * Failure cases:
 * - Unmapped chunks are absent from the result. Missing parent links or cycles stop a walk. Database errors propagate.
 * Side effects:
 * - Read-only queries and per-chunk sets in memory.
 */
export async function citedNodeScope(
  db: Prisma.TransactionClient,
  materializationId: string,
  chunkIds: readonly string[],
): Promise<Map<string, CitedNodeScope>> {
  const scopes = new Map<string, CitedNodeScope>();
  if (chunkIds.length === 0) return scopes;

  // Load ancestry alongside the chunk mappings so a parent-level issue is visible even if it amended no wording.
  const [mappings, nodes] = await Promise.all([
    db.legalDocumentChunkNode.findMany({
      where: { materializationId, chunkId: { in: [...chunkIds] } },
      select: { chunkId: true, legalDocumentNodeId: true },
    }),
    db.legalDocumentNode.findMany({
      where: { materializationId },
      select: { nodeId: true, parentNodeId: true },
    }),
  ]);
  const parentOf = new Map(
    nodes.map((node) => [node.nodeId, node.parentNodeId]),
  );
  for (const { chunkId, legalDocumentNodeId } of mappings) {
    const scope = {
      nodeIds: new Set([legalDocumentNodeId]),
      scopeNodeIds: new Set<string>(),
    };
    let nodeId: string | null = legalDocumentNodeId;
    while (nodeId && !scope.scopeNodeIds.has(nodeId)) {
      scope.scopeNodeIds.add(nodeId);
      nodeId = parentOf.get(nodeId) ?? null;
    }
    scopes.set(chunkId, scope);
  }
  return scopes;
}
