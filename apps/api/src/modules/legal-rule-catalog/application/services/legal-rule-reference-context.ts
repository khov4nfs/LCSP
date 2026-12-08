import {
  LEGAL_RULE_REFERENCE_PREVIEW_LIMITS as LIMITS,
  type LegalRuleSourceProvision,
  type LegalRuleSourceReferenceContext,
  type PreparationRuleInput,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
  type LegalDocumentGraph,
  type LegalDocumentNode,
  type LegalDocumentReference,
} from "@lcsp/contracts/legal-source";
import { resolveRequiredInstrumentLabel } from "../../../legal-source/domain/document-graph.js";

// A preview needs structural text and identity from the pinned graph, without retrieval windows.
type ReferenceNode = Pick<
  LegalDocumentNode,
  | "nodeId"
  | "documentId"
  | "nodeType"
  | "parentNodeId"
  | "ordinal"
  | "structuralPath"
  | "title"
  | "content"
  | "legalEffectStatus"
  | "pageStart"
  | "pageEnd"
>;
type ReferenceEdge = Pick<
  LegalDocumentReference,
  | "referenceId"
  | "text"
  | "charStart"
  | "fromNodeId"
  | "toNodeId"
  | "resolutionState"
>;

type ReferenceGraph = {
  nodes: ReferenceNode[];
  references: ReferenceEdge[];
  chunkMappings: LegalDocumentGraph["chunkMappings"];
};

/**
 * Business purpose: Expand one resolved legal reference to its exact structural scope.
 * Business rules:
 * - A point includes its legal ancestors and its own subtree, never sibling points.
 * - A clause includes its article context and every descendant point; an article includes its entire subtree.
 * - Follow structural parent/child identities only, not further reference edges.
 * Execution flow:
 * 1. Walk the legal ancestors of the resolved target.
 * 2. Traverse the target subtree in source order, guarding against duplicate nodes.
 * 3. Return the ordered ancestor and target nodes without truncating source content.
 * Failure cases:
 * - A missing parent stops ancestor traversal; repeated node identities are not visited twice.
 * Side effects:
 * - None. No source node or citation is modified.
 */
function referenceHierarchy(
  target: ReferenceNode,
  nodes: Map<string, ReferenceNode>,
  children: Map<string, ReferenceNode[]>,
): ReferenceNode[] {
  const provisionTypes = new Set<string>([
    N.ARTICLE,
    N.CLAUSE,
    N.PARAGRAPH,
    N.SUBPARAGRAPH,
    N.POINT,
    N.ITEM,
  ]);
  const ancestors: ReferenceNode[] = [];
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
 * Business purpose: Supply untruncated direct-reference context to selected rule preparation.
 * Business rules:
 * - References come only from exact pinned citation nodes and their legal ancestors.
 * - Unresolved or ambiguous references remain explicit; a resolved target carries its full hierarchy.
 * - Structural graph evidence is supplementary context and does not expand the sourceRef allowlist.
 * Execution flow:
 * 1. Index the graph and locate the selected citation nodes and their legal ancestors.
 * 2. Resolve every direct reference and expand its target hierarchy in source order.
 * 3. Return stable, deduplicated reference records with exact text and provenance.
 * Failure cases:
 * - A missing or ambiguous target is represented by null, not a fabricated provision.
 * Side effects:
 * - None. Returns an immutable-input projection.
 */
export function fullPreparationReferences(
  graph: ReferenceGraph,
  chunkIds: readonly string[],
): NonNullable<PreparationRuleInput["referenceContext"]>["references"] {
  const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const children = new Map<string, ReferenceNode[]>();
  const titles = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.nodeType === N.DOCUMENT) titles.set(node.documentId, node.title);
    if (!node.parentNodeId) continue;
    const siblings = children.get(node.parentNodeId) ?? [];
    siblings.push(node);
    children.set(node.parentNodeId, siblings);
  }
  for (const siblings of children.values())
    siblings.sort(
      (a, b) => a.ordinal - b.ordinal || a.nodeId.localeCompare(b.nodeId),
    );
  const provisionTypes = new Set<string>([
    N.ARTICLE,
    N.CLAUSE,
    N.PARAGRAPH,
    N.SUBPARAGRAPH,
    N.POINT,
    N.ITEM,
  ]);
  const selected = new Set(chunkIds);
  const origins = new Set<string>();
  for (const mapping of graph.chunkMappings) {
    if (!selected.has(mapping.chunkId)) continue;
    let node = nodes.get(mapping.legalDocumentNodeId);
    const seen = new Set<string>();
    while (node && !seen.has(node.nodeId)) {
      seen.add(node.nodeId);
      origins.add(node.nodeId);
      const parent = node.parentNodeId
        ? nodes.get(node.parentNodeId)
        : undefined;
      node =
        parent &&
        parent.documentId === node.documentId &&
        provisionTypes.has(parent.nodeType)
          ? parent
          : undefined;
    }
  }
  const refs = new Map<string, ReferenceEdge>();
  // Why: A referenced provision (e.g. Clause 1) frequently cites another provision (e.g. Clause 2 Art 11).
  // How: Perform a bounded BFS (up to depth 3) from the origin nodes across resolved target subtrees with cycle guards.
  const MAX_REF_DEPTH = 3;
  const MAX_TOTAL_REFS = 32;
  let frontier = new Set<string>(origins);
  const visitedTargets = new Set<string>();
  /**
   * Business purpose: Collect every descendant node ID under a resolved reference target without revisiting cycles.
   * Business rules:
   * - Nodes already present in `visitedTargets` are skipped so cyclic or shared targets are traversed at most once.
   * Execution flow:
   * 1. Push the root target node onto a local stack.
   * 2. Pop each node, record it in `visitedTargets` and `targetSet`, and push its children.
   * Failure cases:
   * - Missing children entries are treated as leaf nodes with no error.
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
  for (
    let depth = 0;
    depth < MAX_REF_DEPTH && frontier.size > 0 && refs.size < MAX_TOTAL_REFS;
    depth += 1
  ) {
    const nextFrontier = new Set<string>();
    for (const ref of graph.references) {
      if (!frontier.has(ref.fromNodeId) || refs.has(ref.referenceId)) continue;
      refs.set(ref.referenceId, ref);
      if (refs.size >= MAX_TOTAL_REFS) break;
      if (ref.resolutionState === R.RESOLVED && ref.toNodeId) {
        enqueueSubtree(ref.toNodeId, nextFrontier);
      }
    }
    frontier = nextFrontier;
  }
  return [...refs.values()]
    .sort(
      (a, b) =>
        a.fromNodeId.localeCompare(b.fromNodeId) ||
        a.charStart - b.charStart ||
        a.referenceId.localeCompare(b.referenceId),
    )
    .map((ref) => {
      const target =
        ref.resolutionState === R.RESOLVED && ref.toNodeId
          ? nodes.get(ref.toNodeId)
          : undefined;
      return {
        referenceId: ref.referenceId,
        fromNodeId: ref.fromNodeId,
        text: ref.text,
        resolutionState: ref.resolutionState,
        target: target
          ? {
              documentId: target.documentId,
              documentTitle: titles.get(target.documentId) ?? target.documentId,
              locator: target.structuralPath,
              nodes: referenceHierarchy(target, nodes, children).map(
                (node) => ({
                  nodeId: node.nodeId,
                  structuralPath: node.structuralPath,
                  nodeType: node.nodeType,
                  content: node.content,
                  legalEffectStatus: node.legalEffectStatus,
                  pageStart: node.pageStart,
                  pageEnd: node.pageEnd,
                }),
              ),
            }
          : null,
      };
    });
}

/**
 * Business purpose: Preview the source text of a uniquely resolved provision cited in the catalog picker.
 * Business rules:
 * - A reference retains its original resolution state and wording. Only a resolved target contributes text.
 * - A target includes its legal ancestors and its subtree in source order. References inside that target are not followed.
 * Execution flow:
 * 1. Find the resolved target and its document title in the pinned graph.
 * 2. Walk its subtree and collect source text up to the preview character limit.
 * 3. Return the structural locator and excerpt, marking any omitted text.
 * Failure cases:
 * - Missing, ambiguous or unresolved targets carry no excerpt.
 * Side effects:
 * - Pure projection. The source graph and evidence text are left intact.
 */
function preview(
  ref: ReferenceEdge,
  nodes: Map<string, ReferenceNode>,
  children: Map<string, ReferenceNode[]>,
  titles: Map<string, string>,
): LegalRuleSourceReferenceContext {
  const base = {
    referenceId: ref.referenceId,
    text: ref.text,
    resolutionState: ref.resolutionState,
  };
  const target =
    ref.resolutionState === R.RESOLVED && ref.toNodeId
      ? nodes.get(ref.toNodeId)
      : undefined;
  if (!target) {
    const requiredInstrument =
      ref.resolutionState === R.UNRESOLVED
        ? resolveRequiredInstrumentLabel({
            fromNodeId: ref.fromNodeId,
            charStart: ref.charStart,
            text: ref.text,
            nodes,
          })
        : undefined;
    return {
      ...base,
      ...(requiredInstrument ? { requiredInstrument } : {}),
      target: null,
    };
  }

  // Preview is bounded for display only; preparation uses the untruncated hierarchy.
  let body = "";
  for (const node of referenceHierarchy(target, nodes, children)) {
    if (body.length > LIMITS.excerptCharacters) break;
    const content = node.content.trim();
    if (content)
      body +=
        (body ? "\n" : "") + content.slice(0, LIMITS.excerptCharacters + 1);
  }
  const excerpt = body
    .slice(0, LIMITS.excerptCharacters)
    .replace(/[\uD800-\uDBFF]$/u, "");
  return {
    ...base,
    target: {
      documentId: target.documentId,
      documentTitle: titles.get(target.documentId) ?? target.documentId,
      locator: target.structuralPath,
      excerpt,
      truncated: excerpt.length < body.length,
    },
  };
}

/**
 * Business purpose: Build bounded cross-reference previews for a catalog rule's citation chunks.
 * Business rules:
 * - Reuse `fullPreparationReferences` so list items and preparation inputs resolve identical targets.
 * - Bound each preview excerpt to `LIMITS.excerptCharacters` for list-view readability.
 * Execution flow:
 * 1. Resolve full reference targets from the pinned graph for `chunkIds`.
 * 2. Project each target's node contents into a bounded `LegalRuleSourceReferenceContext` entry.
 * Failure cases:
 * - Unresolved or ambiguous targets retain `target: null`.
 * Side effects:
 * - None: pure read-only projection.
 */
export function previewReferencesForChunks(
  graph: ReferenceGraph,
  chunkIds: readonly string[],
): LegalRuleSourceReferenceContext[] {
  const full = fullPreparationReferences(graph, chunkIds);
  return full.slice(0, LIMITS.references).map((ref) => {
    if (!ref.target) {
      return {
        referenceId: ref.referenceId,
        text: ref.text,
        resolutionState: ref.resolutionState,
        target: null,
      };
    }
    let body = "";
    for (const node of ref.target.nodes) {
      if (body.length > LIMITS.excerptCharacters) break;
      const content = node.content.trim();
      if (content) {
        body +=
          (body ? "\n" : "") + content.slice(0, LIMITS.excerptCharacters + 1);
      }
    }
    const excerpt = body
      .slice(0, LIMITS.excerptCharacters)
      .replace(/[\uD800-\uDBFF]$/u, "");
    return {
      referenceId: ref.referenceId,
      text: ref.text,
      resolutionState: ref.resolutionState,
      target: {
        documentId: ref.target.documentId,
        documentTitle: ref.target.documentTitle,
        locator: ref.target.locator,
        excerpt,
        truncated: excerpt.length < body.length,
      },
    };
  });
}

/**
 * Business purpose: Attach direct legal-reference context to the catalog provisions on the current page.
 * Business rules:
 * - Start at the exact selected chunk nodes. A structural ancestor contributes only wording present in the composed preview.
 * - The pinned source graph owns target resolution. Display context never becomes an import citation.
 * Execution flow:
 * 1. Index chunk mappings, outgoing references and document structure from the pinned graph.
 * 2. Collect direct references for the page's selected provision parts and applicable ancestors.
 * 3. Deduplicate and return bounded previews, prioritizing the selected provision over its ancestors.
 * Failure cases:
 * - A chunk without a graph mapping has no preview. Unresolved and ambiguous references remain visible.
 * Side effects:
 * - None. Returns new provision views without changing source chunks or rules.
 */
export function attachLegalRuleReferenceContext(
  items: LegalRuleSourceProvision[],
  chunkIdsByLocator: Map<string, string>,
  graph: ReferenceGraph,
): LegalRuleSourceProvision[] {
  const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const titles = new Map<string, string>();
  const children = new Map<string, ReferenceNode[]>();
  const mappedNodes = new Map(
    graph.chunkMappings.map(({ chunkId, legalDocumentNodeId }) => [
      chunkId,
      legalDocumentNodeId,
    ]),
  );
  const outgoing = new Map<string, ReferenceEdge[]>();

  // Index once per page so repeated ancestor and target lookups share the same source snapshot.
  for (const node of graph.nodes) {
    if (node.nodeType === N.DOCUMENT) titles.set(node.documentId, node.title);
    if (node.parentNodeId) {
      const siblings = children.get(node.parentNodeId) ?? [];
      siblings.push(node);
      children.set(node.parentNodeId, siblings);
    }
  }
  for (const siblings of children.values())
    siblings.sort((left, right) => left.ordinal - right.ordinal);
  for (const ref of graph.references) {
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

  return items.map((item) => {
    const selectedNodes = new Set<string>();
    for (const { locator } of item.citationLocatorRefs) {
      // Exact part locators identify the chosen provision independently of its ancestor citations.
      if (locator.replace(/::part-\d+$/u, "") !== item.locator) continue;
      const chunkId = chunkIdsByLocator.get(locator);
      const nodeId = chunkId && mappedNodes.get(chunkId);
      if (nodeId) selectedNodes.add(nodeId);
    }
    const refs = new Map<string, ReferenceEdge>();
    const description = item.description.replace(/\s+/gu, " ");
    for (const id of selectedNodes) {
      let node = nodes.get(id);
      while (
        node &&
        [N.ARTICLE, N.CLAUSE, N.PARAGRAPH, N.POINT].some(
          (kind) => kind === node?.nodeType,
        )
      ) {
        for (const ref of outgoing.get(node.nodeId) ?? []) {
          // Match the whole ancestor source line so an identical locator in the
          // leaf cannot accidentally pull a different reference from its parent.
          const lineStart =
            node.content.lastIndexOf("\n", ref.charStart - 1) + 1;
          const nextBreak = node.content.indexOf(
            "\n",
            ref.charStart + ref.text.length,
          );
          const sourceLine = node.content
            .slice(lineStart, nextBreak < 0 ? undefined : nextBreak)
            .trim()
            .replace(/\s+/gu, " ");
          if (
            selectedNodes.has(node.nodeId) ||
            (sourceLine && description.includes(sourceLine))
          )
            refs.set(ref.referenceId, ref);
        }
        node = node.parentNodeId ? nodes.get(node.parentNodeId) : undefined;
      }
    }
    return {
      ...item,
      referenceContext: [...refs.values()]
        .slice(0, LIMITS.references)
        .map((ref) => preview(ref, nodes, children, titles)),
    };
  });
}
