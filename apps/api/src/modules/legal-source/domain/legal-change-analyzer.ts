import {
  LEGAL_CHANGE_TYPES as T,
  LEGAL_DEPENDENCY_COMPLETENESS,
  type LegalChange,
  type LegalDependencyManifest,
  type LegalDependencyProvisionRef,
} from "@lcsp/contracts/assessment-domain";
import {
  LEGAL_RELATION_KINDS,
  LEGAL_RELATION_REVIEW_STATES,
} from "@lcsp/contracts/legal-source";
import { provisionKey } from "../../legal-rule-catalog/domain/carry-forward-classification.js";

type ChangeType = LegalChange["type"];
type ChangeIndex = Map<
  string,
  Map<
    ChangeType,
    { provision: LegalDependencyProvisionRef; rules: Set<string> }
  >
>;

/**
 * Business purpose: Accumulate one legal change with every assessment rule depending on the same provision.
 * Business rules:
 * - One change per document, locator and kind is reported, regardless of how many rules cite it.
 * Execution flow:
 * 1. Address the portable provision.
 * 2. Merge the affected rule into the selected change kind.
 * Failure cases:
 * - An empty list of provisions leaves the report unchanged.
 * Side effects:
 * - Updates only the in-memory report index.
 */
function addChanges(
  report: ChangeIndex,
  type: ChangeType,
  refs: readonly LegalDependencyProvisionRef[],
  ruleId: string,
): void {
  for (const provision of refs) {
    const key = provisionKey(provision.documentId, provision.locator);
    const byType =
      report.get(key) ??
      new Map<
        ChangeType,
        { provision: LegalDependencyProvisionRef; rules: Set<string> }
      >();
    const group = byType.get(type) ?? { provision, rules: new Set<string>() };
    group.rules.add(ruleId);
    byType.set(type, group);
    report.set(key, byType);
  }
}

/**
 * Business purpose: Compare a legal slice as a set so report ordering does not fabricate a change.
 * Business rules:
 * - Provision comparisons discard presentation and record order.
 * Execution flow:
 * 1. Encode each entry in its portable representation.
 * 2. Compare the identities and contents of both slices.
 * Failure cases:
 * - Empty slices compare equally.
 * Side effects:
 * - Pure and order-independent.
 */
function differs<T>(
  previous: readonly T[],
  current: readonly T[],
  encode: (entry: T) => string,
): boolean {
  const left = new Set(previous.map(encode));
  const right = new Set(current.map(encode));
  return (
    left.size !== right.size || [...left].some((entry) => !right.has(entry))
  );
}

/**
 * Business purpose: Join equivalent legal provision identities across source materializations.
 * Business rules:
 * - A source document and locator supply the same portable key used by catalog comparison.
 * Execution flow:
 * 1. Read the business citation from the manifest reference.
 * 2. Encode it as one portable key.
 * Failure cases:
 * - The manifest schema requires both citation fields before they are considered here.
 * Side effects:
 * - Pure lookup key construction.
 */
function refKey({ documentId, locator }: LegalDependencyProvisionRef): string {
  return provisionKey(documentId, locator);
}

/**
 * Business purpose: Compare a provision's authored wording and known effect without relying on row identity.
 * Business rules:
 * - Any changed reference identity, source wording, status or resolved wording changes its report fingerprint.
 * Execution flow:
 * 1. Gather the portable reference fields.
 * 2. Encode them in a fixed order.
 * Failure cases:
 * - An older manifest may lack optional status or effective wording; only available fields are compared.
 * Side effects:
 * - Pure transformation of the cited fields.
 */
function refFingerprint(ref: LegalDependencyProvisionRef): string {
  return JSON.stringify([
    refKey(ref),
    ref.contentSha256,
    ref.legalEffectStatus,
    ref.effectiveContentDigest,
  ]);
}

/**
 * Business purpose: Explain which legal provisions changed without reinterpreting their original text.
 * Business rules:
 * - Stored base manifests are the historical authority. Missing history cannot prove that an existing provision was added or amended.
 * - Effect changes, reference changes, and scope changes receive their own categories and stable provision locators.
 * Execution flow:
 * 1. Compare primary citations for every available historical rule.
 * 2. Record semantic, applicability, exception, reference and unresolved-effect changes.
 * 3. Merge affected rules by provision and return a deterministic report.
 * Failure cases:
 * - Legacy rules without a stored base report only additions backed by the source inventory and known target issues.
 * Side effects:
 * - Pure analysis of the caller's manifests and source inventory.
 */
export function analyzeLegalChanges(
  base: ReadonlyMap<string, LegalDependencyManifest>,
  target: ReadonlyMap<string, LegalDependencyManifest>,
  newProvisionKeys: readonly string[] = [],
): LegalChange[] {
  const report: ChangeIndex = new Map();
  const actualAdditions = new Set(newProvisionKeys);
  const dependentRules = new Map<string, Set<string>>();
  // Report all rules citing an affected provision even when only one manifest exposes the changed semantic role.
  for (const manifests of [base, target]) {
    for (const [ruleId, manifest] of manifests) {
      for (const ref of [
        ...manifest.primaryProvisions,
        ...manifest.definitions,
        ...manifest.exceptions,
      ]) {
        const key = refKey(ref);
        const dependants = dependentRules.get(key) ?? new Set<string>();
        dependants.add(ruleId);
        dependentRules.set(key, dependants);
      }
    }
  }
  for (const ruleId of new Set([...base.keys(), ...target.keys()])) {
    const previous = base.get(ruleId);
    const current = target.get(ruleId);
    if (current?.completeness === LEGAL_DEPENDENCY_COMPLETENESS.UNRESOLVED)
      addChanges(
        report,
        T.UNRESOLVED_EFFECT,
        current.primaryProvisions,
        ruleId,
      );
    if (!previous) {
      addChanges(
        report,
        T.PROVISION_ADDED,
        current?.primaryProvisions.filter((ref) =>
          actualAdditions.has(refKey(ref)),
        ) ?? [],
        ruleId,
      );
      continue;
    }
    const before = new Map(
      previous.primaryProvisions.map((ref) => [refKey(ref), ref]),
    );
    const after = new Map(
      current?.primaryProvisions.map((ref) => [refKey(ref), ref]) ?? [],
    );
    addChanges(
      report,
      T.PROVISION_REMOVED,
      [...before].filter(([id]) => !after.has(id)).map(([, ref]) => ref),
      ruleId,
    );
    if (!current) continue;
    addChanges(
      report,
      T.PROVISION_ADDED,
      [...after].filter(([id]) => !before.has(id)).map(([, ref]) => ref),
      ruleId,
    );
    for (const [id, ref] of after) {
      const old = before.get(id);
      if (!old) continue;
      if (
        old.contentSha256 !== ref.contentSha256 ||
        old.effectiveContentDigest !== ref.effectiveContentDigest ||
        (!old.effectiveContentDigest &&
          !ref.effectiveContentDigest &&
          previous.effectiveContentDigest !== current.effectiveContentDigest)
      )
        addChanges(report, T.PROVISION_AMENDED, [ref], ruleId);
      if (old.legalEffectStatus !== ref.legalEffectStatus)
        addChanges(report, T.EFFECT_STATUS_CHANGED, [ref], ruleId);
    }
    if (differs(previous.definitions, current.definitions, refFingerprint))
      addChanges(
        report,
        T.DEFINITION_CHANGED,
        current.definitions.length ? current.definitions : previous.definitions,
        ruleId,
      );
    if (
      differs(
        previous.applicabilityConditions,
        current.applicabilityConditions,
        String,
      )
    )
      addChanges(
        report,
        T.APPLICABILITY_CHANGED,
        current.primaryProvisions,
        ruleId,
      );
    const previousAmendments = new Set(
      previous.incomingRelations
        .filter(
          ({ kind, reviewState }) =>
            kind === LEGAL_RELATION_KINDS.AMENDS &&
            reviewState === LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
        )
        .map(({ matchKey }) => matchKey),
    );
    const newAmendment = current.incomingRelations.some(
      ({ kind, reviewState, matchKey }) =>
        kind === LEGAL_RELATION_KINDS.AMENDS &&
        reviewState === LEGAL_RELATION_REVIEW_STATES.CONFIRMED &&
        !previousAmendments.has(matchKey),
    );
    if (
      differs(previous.exceptions, current.exceptions, refFingerprint) ||
      differs(
        previous.exceptionTextDigests,
        current.exceptionTextDigests,
        String,
      ) ||
      newAmendment
    )
      addChanges(
        report,
        T.EXCEPTION_ADDED,
        current.exceptions.length
          ? current.exceptions
          : current.primaryProvisions,
        ruleId,
      );
    if (
      !newAmendment &&
      previous.incomingRelationsDigest !== current.incomingRelationsDigest
    )
      addChanges(
        report,
        T.REFERENCE_CHANGED,
        current.primaryProvisions,
        ruleId,
      );
  }
  return [...report.values()]
    .flatMap((byType) =>
      [...byType].map(([type, { provision, rules }]) => ({
        type,
        documentId: provision.documentId,
        locator: provision.locator,
        affectedRuleIds: [
          ...(dependentRules.get(refKey(provision)) ?? rules),
        ].sort(),
      })),
    )
    .sort(
      (a, b) =>
        a.documentId.localeCompare(b.documentId) ||
        a.locator.localeCompare(b.locator) ||
        a.type.localeCompare(b.type),
    );
}
