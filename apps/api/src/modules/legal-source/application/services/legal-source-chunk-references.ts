import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
  type LegalReferenceResolutionState,
  type LegalSourceChunkReferenceContext,
} from "@lcsp/contracts/legal-source";
import { resolveRequiredInstrumentLabel } from "../../domain/document-graph.js";

const MAX_CHUNK_REFERENCES = 8;
const MAX_EXCERPT_CHARACTERS = 1200;

export type ChunkReferenceNodeRow = {
  nodeId: string;
  documentId: string;
  nodeType: string;
  parentNodeId: string | null;
  ordinal: number;
  structuralPath: string;
  title: string;
  content: string;
};

export type ChunkReferenceEdgeRow = {
  referenceId: string;
  text: string;
  charStart: number;
  fromNodeId: string;
  toNodeId: string | null;
  resolutionState: string;
};

/**
 * Business purpose: Expand one resolved legal reference to its exact structural scope for chunk preview.
 * Business rules:
 * - Only follow structural parent/child identities within the same document, never secondary reference edges.
 * - Include legal ancestors above the target and the target's own subtree in source order.
 * Execution flow:
 * 1. Walk legal provision ancestors of the resolved target node.
 * 2. Traverse the target subtree in depth-first source order without revisiting nodes.
 * Failure cases:
 * - Missing parents stop ancestor traversal; duplicate node IDs are skipped.
 * Side effects:
 * - None: pure read-only structural traversal.
 */
function referenceHierarchy(
  target: ChunkReferenceNodeRow,
  nodes: Map<string, ChunkReferenceNodeRow>,
  children: Map<string, ChunkReferenceNodeRow[]>,
): ChunkReferenceNodeRow[] {
  const provisionTypes = new Set<string>([
    N.ARTICLE,
    N.CLAUSE,
    N.PARAGRAPH,
    N.SUBPARAGRAPH,
    N.POINT,
    N.ITEM,
  ]);
  const ancestors: ChunkReferenceNodeRow[] = [];
  const visited = new Set([target.nodeId]);
  let parent = target.parentNodeId ? nodes.get(target.parentNodeId) : undefined;
  while (
    parent &&
    parent.documentId === target.documentId &&
    provisionTypes.has(parent.nodeType) &&
    !visited.has(parent.nodeId)
  ) {
    ancestors.unshift(parent);
    visited.add(parent.nodeId);
    parent = parent.parentNodeId ? nodes.get(parent.parentNodeId) : undefined;
  }
  const result = [...ancestors];
  visited.delete(target.nodeId);
  const stack = [target];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.documentId !== target.documentId || visited.has(node.nodeId))
      continue;
    visited.add(node.nodeId);
    result.push(node);
    const descendants = children.get(node.nodeId) ?? [];
    for (let index = descendants.length - 1; index >= 0; index--)
      stack.push(descendants[index]);
  }
  return result;
}

/**
 * Business purpose: Resolve direct cross-reference previews for a page of managed document chunks.
 * Business rules:
 * - Only outgoing references from the chunk's mapped graph node (and its legal ancestors if present) are included.
 * - Resolved references include bounded excerpt text; ambiguous or unresolved references keep a null target.
 * Execution flow:
 * 1. Index graph nodes, parent-child ordering, document titles, and outgoing references.
 * 2. For each chunk ID, collect outgoing references from its mapped node, deduplicate, and bound to MAX_CHUNK_REFERENCES.
 * 3. Build target excerpts for resolved references and return a map keyed by chunk ID.
 * Failure cases:
 * - Unmapped chunks or missing target nodes yield empty lists or null targets without throwing.
 * Side effects:
 * - None: pure in-memory projection.
 */
export function resolveChunkReferenceContexts(input: {
  chunkIds: readonly string[];
  chunkMappings: readonly { chunkId: string; legalDocumentNodeId: string }[];
  references: readonly ChunkReferenceEdgeRow[];
  nodes: readonly ChunkReferenceNodeRow[];
}): Map<string, LegalSourceChunkReferenceContext[]> {
  const result = new Map<string, LegalSourceChunkReferenceContext[]>();
  if (!input.chunkIds.length || !input.references.length || !input.nodes.length)
    return result;

  const nodes = new Map(input.nodes.map((node) => [node.nodeId, node]));
  const children = new Map<string, ChunkReferenceNodeRow[]>();
  const titles = new Map<string, string>();
  for (const node of input.nodes) {
    if (node.nodeType === N.DOCUMENT) titles.set(node.documentId, node.title);
    if (!node.parentNodeId) continue;
    const siblings = children.get(node.parentNodeId) ?? [];
    siblings.push(node);
    children.set(node.parentNodeId, siblings);
  }
  for (const siblings of children.values())
    siblings.sort((left, right) => left.ordinal - right.ordinal);

  const outgoing = new Map<string, ChunkReferenceEdgeRow[]>();
  for (const ref of input.references) {
    const refs = outgoing.get(ref.fromNodeId) ?? [];
    refs.push(ref);
    outgoing.set(ref.fromNodeId, refs);
  }
  for (const refs of outgoing.values())
    refs.sort(
      (left, right) =>
        left.charStart - right.charStart ||
        left.referenceId.localeCompare(right.referenceId),
    );

  const chunkToNode = new Map(
    input.chunkMappings.map((m) => [m.chunkId, m.legalDocumentNodeId]),
  );

  const provisionTypes = new Set<string>([
    N.ARTICLE,
    N.CLAUSE,
    N.PARAGRAPH,
    N.POINT,
  ]);

  for (const chunkId of input.chunkIds) {
    const nodeId = chunkToNode.get(chunkId);
    if (!nodeId) continue;

    // Why: Leaf-only chunks (e.g. Point or Clause) omit standalone parent Article/Clause chunks,
    // so cross-references written in a parent Article lead-in or Clause lead-in live on ancestor graph nodes.
    // Furthermore, a resolved target may itself reference another provision (deep ref).
    // How: Walk up legal provision ancestors to seed the frontier, then run bounded BFS (depth <= 3)
    // across resolved targets and their subtrees with cycle and count guards.
    const refsMap = new Map<string, ChunkReferenceEdgeRow>();
    const frontier = new Set<string>();
    const visitedAncestors = new Set<string>();
    let current = nodes.get(nodeId);
    while (
      current &&
      !visitedAncestors.has(current.nodeId) &&
      provisionTypes.has(current.nodeType)
    ) {
      visitedAncestors.add(current.nodeId);
      frontier.add(current.nodeId);
      current = current.parentNodeId
        ? nodes.get(current.parentNodeId)
        : undefined;
    }

    const MAX_REF_DEPTH = 3;
    const visitedTargets = new Set<string>();
    /**
     * Business purpose: Collect all descendant node IDs under a resolved reference target for bounded deep-reference expansion.
     * Business rules:
     * - Skips any node already in `visitedTargets` so cyclic cross-references terminate cleanly.
     * Execution flow:
     * 1. Initialize a DFS stack with `rootId`.
     * 2. Visit each unvisited node, record it in `visitedTargets` and `targetSet`, and enqueue its children.
     * Failure cases:
     * - Missing child lists are treated as leaf nodes.
     * Side effects:
     * - Mutates `visitedTargets` and `targetSet` in memory only.
     */
    const enqueueSubtree = (rootId: string, targetSet: Set<string>) => {
      const stack = [rootId];
      while (stack.length > 0) {
        const id = stack.pop()!;
        if (visitedTargets.has(id)) continue;
        visitedTargets.add(id);
        targetSet.add(id);
        for (const child of children.get(id) ?? []) {
          stack.push(child.nodeId);
        }
      }
    };
    let activeFrontier = frontier;
    for (
      let depth = 0;
      depth < MAX_REF_DEPTH &&
      activeFrontier.size > 0 &&
      refsMap.size < MAX_CHUNK_REFERENCES;
      depth += 1
    ) {
      const nextFrontier = new Set<string>();
      for (const candidateNodeId of activeFrontier) {
        for (const ref of outgoing.get(candidateNodeId) ?? []) {
          if (!refsMap.has(ref.referenceId)) {
            refsMap.set(ref.referenceId, ref);
            if (refsMap.size >= MAX_CHUNK_REFERENCES) break;
          }
          if (ref.resolutionState === R.RESOLVED && ref.toNodeId) {
            enqueueSubtree(ref.toNodeId, nextFrontier);
          }
        }
        if (refsMap.size >= MAX_CHUNK_REFERENCES) break;
      }
      activeFrontier = nextFrontier;
    }

    const refs = [...refsMap.values()];
    if (!refs.length) continue;

    const previews = refs.slice(0, MAX_CHUNK_REFERENCES).map((ref) => {
      const target =
        ref.resolutionState === R.RESOLVED && ref.toNodeId
          ? nodes.get(ref.toNodeId)
          : undefined;
      const resolutionState =
        ref.resolutionState as LegalReferenceResolutionState;
      if (!target) {
        const requiredInstrument =
          resolutionState === R.UNRESOLVED
            ? resolveRequiredInstrumentLabel({
                fromNodeId: ref.fromNodeId,
                charStart: ref.charStart,
                text: ref.text,
                nodes,
              })
            : undefined;
        return {
          referenceId: ref.referenceId,
          text: ref.text,
          resolutionState,
          ...(requiredInstrument ? { requiredInstrument } : {}),
          target: null,
        };
      }
      const fullText = referenceHierarchy(target, nodes, children)
        .map((node) => node.content.trim())
        .filter(Boolean)
        .join("\n");
      return {
        referenceId: ref.referenceId,
        text: ref.text,
        resolutionState,
        target: {
          documentId: target.documentId,
          documentTitle: titles.get(target.documentId) ?? target.documentId,
          locator: target.structuralPath,
          excerpt: fullText.slice(0, MAX_EXCERPT_CHARACTERS),
          truncated: fullText.length > MAX_EXCERPT_CHARACTERS,
        },
      };
    });

    if (previews.length) result.set(chunkId, previews);
  }

  return result;
}
