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
    // How: Walk up legal provision ancestors (Point -> Clause -> Article) with a cycle guard and collect
    // deduplicated outgoing references in leaf-first order.
    const refsMap = new Map<string, ChunkReferenceEdgeRow>();
    const visited = new Set<string>();
    let current = nodes.get(nodeId);
    while (
      current &&
      !visited.has(current.nodeId) &&
      provisionTypes.has(current.nodeType)
    ) {
      visited.add(current.nodeId);
      for (const ref of outgoing.get(current.nodeId) ?? []) {
        if (!refsMap.has(ref.referenceId)) refsMap.set(ref.referenceId, ref);
      }
      current = current.parentNodeId
        ? nodes.get(current.parentNodeId)
        : undefined;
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
