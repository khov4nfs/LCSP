import { WORKFLOW_STATUSES, type WorkflowNode } from "@lcsp/contracts/shared";

/**
 * Business purpose: Show how much of a researcher's quota its running children are not using.
 * Business rules:
 * - A researcher's quota includes itself; only running direct children hold part of the rest.
 * Execution flow:
 * 1. Subtract the researcher and each running child's quota from its allocation.
 * Failure cases:
 * - A node without a reported quota yields no value instead of a guess.
 * Side effects:
 * - Computes a display value only; reservations are unchanged.
 */
export function unusedQuota(node: WorkflowNode, children: WorkflowNode[]) {
  if (node.quota === undefined) return undefined;
  const held = children
    .filter((child) => child.status === WORKFLOW_STATUSES.running)
    .reduce((sum, child) => sum + (child.quota ?? 0), 0);
  return Math.max(0, node.quota - 1 - held);
}
