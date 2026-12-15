import {
  LEGAL_DEPENDENCY_COMPLETENESS,
  MANIFEST_COMPONENTS as M,
  type LegalDependencyManifest,
  type LegalDependencyProvisionRef,
  type ManifestComponent,
} from "@lcsp/contracts/assessment-domain";
import {
  canonicalJson,
  sha256Hex,
} from "./compliance-rule-set-integrity.validator.js";

// Bump this revision whenever a resolver change can alter the legal projection of the same inputs.
export const EFFECT_POLICY_REVISION = "legal-effect-v1";

type DigestInput = Omit<LegalDependencyManifest, "dependencyDigest">;

/**
 * Business purpose: Fingerprint a legal dependency independently of physical storage identity.
 * Business rules:
 * - Canonical JSON represents the supplied business components in stable key order.
 * Execution flow:
 * 1. Canonicalize the component.
 * 2. Hash its UTF-8 bytes with SHA-256.
 * Failure cases:
 * - The caller must supply JSON-compatible legal data.
 * Side effects:
 * - Pure; reads and writes no state.
 */
export function digestLegalDependency(value: unknown): string {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

/**
 * Business purpose: Pin a provision by portable citation and stored source identity.
 * Business rules:
 * - Effective wording is accounted for separately, and row and chunk ids cannot affect reuse.
 * Execution flow:
 * 1. Pick the portable fields.
 * 2. Sort their canonical representations.
 * Failure cases:
 * - An empty slice represents no dependencies in this component.
 * Side effects:
 * - Pure; does not mutate the references.
 */
function portableRefs(refs: readonly LegalDependencyProvisionRef[]): string[] {
  return [
    ...new Set(
      refs.map(({ documentId, locator, contentSha256, legalEffectStatus }) =>
        canonicalJson({
          documentId,
          locator,
          contentSha256,
          legalEffectStatus: legalEffectStatus ?? null,
        }),
      ),
    ),
  ].sort();
}

/**
 * Business purpose: Derive the independent causes a reassessment can use to explain execution.
 * Business rules:
 * - Evaluation date and physical row ids cannot invalidate unchanged law by themselves.
 * Execution flow:
 * 1. Canonicalize unordered dependency sets.
 * 2. Return the fixed component map.
 * Failure cases:
 * - Incompleteness is handled by the manifest comparison, outside the component map.
 * Side effects:
 * - Pure; does not change the manifest.
 */
function components(input: DigestInput): Record<ManifestComponent, unknown> {
  return {
    [M.PROVISIONS]: portableRefs(input.primaryProvisions),
    [M.EFFECTIVE_CONTENT]: input.effectiveContentDigest,
    [M.DEFINITIONS]: portableRefs(input.definitions),
    [M.EXCEPTIONS]: [
      portableRefs(input.exceptions),
      [...new Set(input.exceptionTextDigests)].sort(),
    ],
    [M.APPLICABILITY]: [...new Set(input.applicabilityConditions)].sort(),
    [M.SEMANTIC_CLOSURE]: input.semanticClosureDigest,
    [M.INCOMING_RELATIONS]: input.incomingRelationsDigest,
    [M.RULE_CONTENT]: input.ruleContentDigest,
    [M.EFFECT_POLICY]: input.effectPolicyRevision,
  };
}

/**
 * Business purpose: Identify the legal state on which an assessment rule's decision depends.
 * Business rules:
 * - Every legal component contributes; the selected date matters only through its resolved effects.
 * Execution flow:
 * 1. Build the portable component map.
 * 2. Hash it for storage with the audit item.
 * Failure cases:
 * - A matching hash alone cannot establish completeness or authorization for reuse.
 * Side effects:
 * - Pure; reads and writes no state.
 */
export function computeLegalDependencyDigest(input: DigestInput): string {
  return digestLegalDependency(components(input));
}

/**
 * Business purpose: Explain the legal dependency changes between two pinned versions of a rule.
 * Business rules:
 * - An unchanged conclusion requires both versions to be complete and every component to match.
 * Execution flow:
 * 1. Compare the canonical component values.
 * 2. Return the changed components and reuse signal.
 * Failure cases:
 * - Missing or unresolved projections cannot prove equivalence even when known slices match.
 * Side effects:
 * - Pure; reads and writes no state.
 */
export function diffManifests(
  base: LegalDependencyManifest,
  target: LegalDependencyManifest,
): {
  unchanged: boolean;
  changed: ManifestComponent[];
} {
  const previous = components(base);
  const current = components(target);
  const changed = Object.values(M).filter(
    (component) =>
      canonicalJson(previous[component]) !== canonicalJson(current[component]),
  );
  return {
    unchanged:
      changed.length === 0 &&
      base.completeness === LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE &&
      target.completeness === LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    changed,
  };
}
