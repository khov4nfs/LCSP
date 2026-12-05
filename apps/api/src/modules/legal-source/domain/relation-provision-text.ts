export interface ProvisionTextNode {
  nodeId: string;
  parentNodeId: string | null;
  ordinal: number;
  content: string;
}

/**
 * Business purpose: Show an administrator the whole provision a relation points to, not only its lead-in line.
 *
 * Business rules:
 * - A Clause node stores only its own opening text; its points and sub-points are separate child nodes.
 * - A relation that targets a Clause is judged on the Clause with every nested point, in source order.
 * - Empty descendants are skipped and the stored node text is never altered.
 *
 * Execution flow:
 * 1. Start from the provision's own text.
 * 2. Append each child's text in ordinal order, descending depth-first through nested points.
 * 3. Join the nonempty fragments with line breaks.
 *
 * Failure cases:
 * - An unknown node or a node without descendants yields its own (possibly empty) text; cycles are cut by a depth limit.
 *
 * Side effects:
 * - None: pure in-memory composition for display.
 */
export function composeProvisionText(
  nodeId: string,
  nodes: ProvisionTextNode[],
  maxDepth = 6,
): string {
  const byParent = new Map<string, ProvisionTextNode[]>();
  for (const node of nodes) {
    if (!node.parentNodeId) continue;
    byParent.set(node.parentNodeId, [
      ...(byParent.get(node.parentNodeId) ?? []),
      node,
    ]);
  }
  const own = nodes.find((node) => node.nodeId === nodeId);
  const parts: string[] = [];
  // Depth-first walk with an explicit stack; children are pushed in reverse so they pop in ordinal order.
  const stack = own ? [{ node: own, depth: 0 }] : [];
  for (let item = stack.pop(); item; item = stack.pop()) {
    const text = item.node.content.trim();
    if (text) parts.push(text);
    if (item.depth >= maxDepth) continue;
    const children = [...(byParent.get(item.node.nodeId) ?? [])].sort(
      (a, b) => b.ordinal - a.ordinal,
    );
    for (const child of children)
      stack.push({ node: child, depth: item.depth + 1 });
  }
  return parts.join("\n");
}
