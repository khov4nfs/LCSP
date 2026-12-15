import {
  LEGAL_EFFECTIVE_PROVISION_ISSUES as I,
  LEGAL_EFFECT_OPERATIONS as O,
  LEGAL_RELATION_REVIEW_STATES as S,
  type LegalEffectOperation,
  type LegalEffectiveProvisionIssue,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

/** The immutable text of one provision as the pinned legal source states it. */
export interface ProvisionSource {
  nodeId: string;
  documentId: string;
  /** Needed so removing a provision also removes what sits beneath it; omit for a flat list. */
  parentNodeId?: string | null;
  content: string;
}

/** One amendment aimed at one provision, already read from the amending document. */
export interface AmendmentOperationInput {
  relationId: string;
  operation: LegalEffectOperation;
  targetNodeId: string;
  /** The node of the amending document that states the change; kept as provenance. */
  sourceNodeId: string;
  reviewState: LegalRelationReviewState;
  actingEffectiveDate: Date | null;
  oldText: string | null;
  newText: string | null;
  replacementContent: string | null;
}

export interface EffectiveProvisionProvenance {
  relationId: string;
  sourceNodeId: string;
  operation: LegalEffectOperation;
}

/** Derived wording for assessment; never an official consolidated text. */
export interface EffectiveProvision {
  nodeId: string;
  documentId: string;
  originalContent: string;
  /** Null when the provision has been removed. */
  effectiveContent: string | null;
  removed: boolean;
  provenance: EffectiveProvisionProvenance[];
}

export interface EffectiveProvisionIssueReport {
  relationId: string;
  targetNodeId: string;
  issue: LegalEffectiveProvisionIssue;
}

export interface EffectiveProvisionResolution {
  provisions: EffectiveProvision[];
  issues: EffectiveProvisionIssueReport[];
}

/**
 * Business purpose: Derive the wording of a provision after confirmed amendments, so assessment evaluates what the
 * law currently requires while the original text and its locator stay untouched.
 *
 * Business rules:
 * - Only CONFIRMED amendments whose acting document is already in force at the evaluation moment change anything.
 * - An explicit REJECTED decision resolves the proposal and leaves the wording in force as-is.
 * - Amendments to one provision apply in effective-date order. A same-date group can apply only when its
 *   outcome is independent of ordering; relation ids provide stable provenance ordering only.
 * - REPLACE_TEXT needs the old wording to occur exactly once in the current wording; zero or several occurrences
 *   are reported and nothing is changed, because guessing would rewrite a legal obligation.
 * - REPLACE_PROVISION swaps the whole wording; REMOVE_PROVISION leaves no effective wording for the provision and
 *   for every provision beneath it.
 * - The result is derived data for assessment, not an official consolidated text, and is never written back.
 *
 * Execution flow:
 * 1. Index the sources by node id and order the amendments deterministically.
 * 2. Skip rejected amendments and report amendments that are unconfirmed, not yet in force or aimed at an unknown provision.
 * 3. Establish safe same-date groups against the wording in force immediately before each group.
 * 4. Apply safe amendments to their provisions and report the ones that cannot be applied safely.
 * 5. Return only provisions that at least one amendment changed, with the issues found.
 *
 * Failure cases:
 * - NOT_CONFIRMED, NOT_YET_EFFECTIVE, TARGET_NOT_FOUND, TARGET_REMOVED, OLD_TEXT_NOT_FOUND, OLD_TEXT_AMBIGUOUS and
 *   INVALID_OPERATION are reported per amendment; the provision keeps its previous wording.
 * - SAME_DATE_CONFLICT leaves all amendments in an unproven group unapplied.
 *
 * Side effects:
 * - None: pure computation over the supplied snapshots.
 */
export function resolveEffectiveProvisions(
  sources: ReadonlyArray<ProvisionSource>,
  operations: ReadonlyArray<AmendmentOperationInput>,
  evaluatedAt: Date,
): EffectiveProvisionResolution {
  const sourceById = new Map(sources.map((source) => [source.nodeId, source]));
  const resolved = new Map<string, EffectiveProvision>();
  const issues: EffectiveProvisionIssueReport[] = [];
  const childrenOf = new Map<string, string[]>();
  for (const source of sources)
    if (source.parentNodeId)
      childrenOf.set(source.parentNodeId, [
        ...(childrenOf.get(source.parentNodeId) ?? []),
        source.nodeId,
      ]);

  const ordered = [...operations].sort(
    (a, b) =>
      (a.actingEffectiveDate?.getTime() ?? Number.POSITIVE_INFINITY) -
        (b.actingEffectiveDate?.getTime() ?? Number.POSITIVE_INFINITY) ||
      a.relationId.localeCompare(b.relationId, "en"),
  );

  // Index only operations that could apply. A future or unconfirmed amendment cannot obstruct a confirmed one.
  const sameDateGroups = new Map<string, AmendmentOperationInput[]>();
  for (const operation of ordered) {
    const date = operation.actingEffectiveDate?.getTime();
    if (
      operation.reviewState !== S.CONFIRMED ||
      date === undefined ||
      date > evaluatedAt.getTime() ||
      !sourceById.has(operation.targetNodeId)
    )
      continue;
    const key = `${operation.targetNodeId}\u0000${date}`;
    const group = sameDateGroups.get(key) ?? [];
    group.push(operation);
    sameDateGroups.set(key, group);
  }
  const sameDateSafety = new Map<string, boolean>();

  for (const operation of ordered) {
    /**
     * Business purpose: Record why one amendment left its provision's wording unchanged, so an administrator can see it.
     *
     * Business rules:
     * - Each report names the amendment relation and its target provision, never the wording itself.
     *
     * Execution flow:
     * 1. Append the relation id, target node and issue to the result list.
     *
     * Failure cases:
     * - None: any issue value is recorded as given.
     *
     * Side effects:
     * - Appends to the in-memory issue list only.
     */
    const report = (issue: LegalEffectiveProvisionIssue) =>
      issues.push({
        relationId: operation.relationId,
        targetNodeId: operation.targetNodeId,
        issue,
      });
    // Rejection is an adjudicated decision, so only pending review is reported as unconfirmed.
    if (operation.reviewState === S.REJECTED) continue;
    if (operation.reviewState !== S.CONFIRMED) {
      report(I.NOT_CONFIRMED);
      continue;
    }
    // A confirmed amendment whose commencement is unknown cannot be proven in or out of force, so it blocks reuse.
    if (!operation.actingEffectiveDate) {
      report(I.INVALID_OPERATION);
      continue;
    }
    if (operation.actingEffectiveDate.getTime() > evaluatedAt.getTime()) {
      report(I.NOT_YET_EFFECTIVE);
      continue;
    }
    const source = sourceById.get(operation.targetNodeId);
    if (!source) {
      report(I.TARGET_NOT_FOUND);
      continue;
    }
    const current = resolved.get(source.nodeId) ?? {
      nodeId: source.nodeId,
      documentId: source.documentId,
      originalContent: source.content,
      effectiveContent: source.content,
      removed: false,
      provenance: [],
    };
    if (current.removed) {
      // A removed provision has no wording left for a later amendment to act on.
      report(I.TARGET_REMOVED);
      continue;
    }
    const content = current.effectiveContent ?? "";
    const key = `${operation.targetNodeId}\u0000${operation.actingEffectiveDate.getTime()}`;
    const group = sameDateGroups.get(key);
    if (group && group.length > 1) {
      // Evaluate the pair before applying either amendment. Testing again after the first application
      // would compare against already edited wording and could reject an independent second change.
      const safe = sameDateSafety.get(key) ?? orderIndependent(content, group);
      sameDateSafety.set(key, safe);
      if (!safe) {
        report(I.SAME_DATE_CONFLICT);
        continue;
      }
    }
    const next = applyOperation(content, operation);
    if (typeof next !== "string" && next !== null) {
      report(next.issue);
      continue;
    }
    const provenance: EffectiveProvisionProvenance = {
      relationId: operation.relationId,
      sourceNodeId: operation.sourceNodeId,
      operation: operation.operation,
    };
    resolved.set(source.nodeId, {
      ...current,
      effectiveContent: next,
      removed: next === null,
      provenance: [...current.provenance, provenance],
    });
    if (next === null)
      for (const descendantId of descendantsOf(source.nodeId, childrenOf)) {
        const descendant = sourceById.get(descendantId)!;
        const existing = resolved.get(descendantId);
        resolved.set(descendantId, {
          nodeId: descendant.nodeId,
          documentId: descendant.documentId,
          originalContent: descendant.content,
          effectiveContent: null,
          removed: true,
          provenance: [...(existing?.provenance ?? []), provenance],
        });
      }
  }

  return { provisions: [...resolved.values()], issues };
}

/**
 * Business purpose: Establish that equal commencement dates imply a single effective wording for a provision.
 * Business rules:
 * - Both amendments must apply successfully in both orders and yield identical wording.
 * Execution flow:
 * 1. Require a pair.
 * 2. Try each amendment on the original wording.
 * 3. Compare both follow-up results.
 * Failure cases:
 * - An invalid order, a removal before another operation, or a group larger than two requires review.
 * Side effects:
 * - Pure computation with no changes to the source or amendment provenance.
 */
function orderIndependent(
  content: string,
  group: readonly AmendmentOperationInput[],
): boolean {
  if (group.length !== 2) return false;
  const [first, second] = group;
  const afterFirst = applyOperation(content, first);
  const afterSecond = applyOperation(content, second);
  if (typeof afterFirst !== "string" || typeof afterSecond !== "string")
    return false;
  const forward = applyOperation(afterFirst, second);
  const reverse = applyOperation(afterSecond, first);
  return typeof forward === "string" && forward === reverse;
}

/**
 * Business purpose: Apply one confirmed amendment to the current wording of one provision.
 *
 * Business rules:
 * - REPLACE_TEXT replaces the single occurrence of the old wording; it needs both old and new wording.
 * - REPLACE_PROVISION needs replacement content; REMOVE_PROVISION yields no wording (null).
 *
 * Execution flow:
 * 1. Branch on the operation.
 * 2. Validate its operands and return the new wording, null for removal, or the issue that prevents it.
 *
 * Failure cases:
 * - Missing operands return INVALID_OPERATION; absent or repeated old wording return OLD_TEXT_NOT_FOUND or
 *   OLD_TEXT_AMBIGUOUS.
 *
 * Side effects:
 * - None: pure string computation.
 */
function applyOperation(
  content: string,
  operation: AmendmentOperationInput,
): string | null | { issue: LegalEffectiveProvisionIssue } {
  switch (operation.operation) {
    case O.REMOVE_PROVISION:
      return null;
    case O.REPLACE_PROVISION:
      return operation.replacementContent
        ? operation.replacementContent
        : { issue: I.INVALID_OPERATION };
    case O.REPLACE_TEXT: {
      if (!operation.oldText || operation.newText === null)
        return { issue: I.INVALID_OPERATION };
      // PDF extraction breaks lines inside a phrase, so any run of whitespace in the old wording matches any run.
      const pattern = new RegExp(
        operation.oldText
          .trim()
          .split(/\s+/u)
          .map((word) => word.replace(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`))
          .join(String.raw`\s+`),
        "gu",
      );
      const matches = [...content.matchAll(pattern)];
      if (matches.length === 0) return { issue: I.OLD_TEXT_NOT_FOUND };
      if (matches.length > 1) return { issue: I.OLD_TEXT_AMBIGUOUS };
      const first = matches[0].index ?? 0;
      const before = content.slice(0, first);
      const after = content.slice(first + matches[0][0].length);
      if (operation.newText !== "") return before + operation.newText + after;
      // Deleting a phrase must not leave a doubled space where it stood.
      return (
        (/\s$/u.test(before) && /^\s/u.test(after)
          ? before.replace(/\s+$/u, "")
          : before) + after
      );
    }
    default:
      return { issue: I.INVALID_OPERATION };
  }
}

/**
 * Business purpose: List every provision beneath one provision so a removal reaches the whole subtree.
 *
 * Business rules:
 * - Descendants are the children, their children and so on; the provision itself is not included.
 *
 * Execution flow:
 * 1. Walk the child index breadth-first from the provision.
 *
 * Failure cases:
 * - A provision with no children returns an empty list.
 *
 * Side effects:
 * - None: read-only walk.
 */
function descendantsOf(
  nodeId: string,
  childrenOf: ReadonlyMap<string, string[]>,
): string[] {
  const found: string[] = [];
  const queue = [...(childrenOf.get(nodeId) ?? [])];
  while (queue.length > 0) {
    const next = queue.shift()!;
    found.push(next);
    queue.push(...(childrenOf.get(next) ?? []));
  }
  return found;
}
