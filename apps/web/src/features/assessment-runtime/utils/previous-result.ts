import {
  RULE_AUDIT_PROGRESS_STATES,
  type RuleAuditCatalog,
} from "@lcsp/contracts/assessment-domain";
import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";

import { PREVIOUS_RESULT_KINDS } from "../config/rule-selection.config";
import type {
  PreviousResultKind,
  RuleAuditProgressState,
} from "../types/rule-selection.types";

/** Verdict and progress of one rule, as returned by the rule audit catalog or request view. */
export interface PreviousResultInput {
  progress: RuleAuditProgressState;
  decisionId?: string | null;
  previousCompliance?: RuleAuditCatalog["rules"][number]["previousCompliance"];
}

/**
 * Business purpose: Tell the customer, per rule, what the last recorded result was so they can decide what to re-evaluate (Figma 76 "Previous result", 77 "Previous result → Current run", 78 scope banner).
 * Business rules:
 * - A recorded compliance verdict always wins: COMPLIANT, NON_COMPLIANT and INSUFFICIENT_EVIDENCE are shown exactly as the accepted decision stored them; an insufficient-evidence result is a finished result, never "not requested" and never a request for the customer.
 * - A rule waiting for customer input is "needs information", never a verdict.
 * - Every other rule is "not requested": absence of a result is never presented as compliance or applicability.
 * Execution flow:
 * 1. Return the stored verdict when the rule has one.
 * 2. Otherwise return needs-information for a rule waiting on the customer.
 * 3. Otherwise return not-requested.
 * Failure cases:
 * - A missing or unrecognised verdict is reported as not requested rather than guessed, so a rule is never shown as compliant without a recorded result.
 * Side effects:
 * - Read-only: derives a label from the supplied catalog data and writes nothing.
 */
export function previousResultOf(
  rule: PreviousResultInput,
): PreviousResultKind {
  if (rule.previousCompliance === RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT)
    return PREVIOUS_RESULT_KINDS.COMPLIANT;
  if (
    rule.previousCompliance === RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
  )
    return PREVIOUS_RESULT_KINDS.NON_COMPLIANT;
  if (
    rule.previousCompliance ===
    RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE
  )
    return PREVIOUS_RESULT_KINDS.INSUFFICIENT_EVIDENCE;
  if (rule.progress === RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER)
    return PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION;
  return PREVIOUS_RESULT_KINDS.NOT_REQUESTED;
}

/** Number of rules per previous result, plus how many already carry a compliance result. */
export interface PreviousResultSummary {
  total: number;
  withResult: number;
  compliant: number;
  nonCompliant: number;
  /** Rules whose accepted result is "could not be established from the evidence"; counted as results, never as compliant. */
  insufficientEvidence: number;
  needsInformation: number;
  notRequested: number;
  otherResults?: number;
}

/**
 * Business purpose: Summarise how many rules are compliant, non-compliant, undetermined for lack of evidence, waiting on the customer or without a result yet, for the dark "Assessment scope" banner and overview surfaces.
 * Business rules:
 * - When `selectedOnly` is enabled, unselected catalog rules (`NOT_SELECTED`) that have no decision or compliance verdict are excluded so bucket counts sum strictly to the rules selected for evaluation.
 * - Counts come only from the supplied rules without double counting.
 * - Aggregate views may include other accepted decisions (such as non-applicable findings) in the ready total via `includeOtherResults`, without assigning a compliance verdict.
 * Execution flow:
 * 1. Narrow the input to selected/evaluated rules when `selectedOnly` is enabled.
 * 2. Classify each rule with `previousResultOf` and increment its bucket and `withResult`.
 * Failure cases:
 * - An empty (or wholly unselected when `selectedOnly` is true) rule list yields all zeros without dividing.
 * Side effects:
 * - Read-only: counts the supplied rules and neither persists nor mutates anything.
 */
export function summarizePreviousResults(
  rules: readonly PreviousResultInput[],
  {
    includeOtherResults = false,
    selectedOnly = false,
  }: { includeOtherResults?: boolean; selectedOnly?: boolean } = {},
): PreviousResultSummary {
  // Why: The workspace banner must reconcile outcome cells with only the rules chosen for assessment rather than inflating "not requested" with unselected catalog entries.
  // How: When selectedOnly is set, keep rules that left NOT_SELECTED or already carry a durable decision/verdict.
  // Invariant: Unselected rules without recorded decisions are omitted while legacy callers without selectedOnly keep counting the full list.
  const scopedRules = selectedOnly
    ? rules.filter(
        (rule) =>
          rule.progress !== RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED ||
          Boolean(rule.decisionId) ||
          (rule.previousCompliance !== null &&
            rule.previousCompliance !== undefined),
      )
    : rules;
  const summary: PreviousResultSummary = {
    total: scopedRules.length,
    withResult: 0,
    compliant: 0,
    nonCompliant: 0,
    insufficientEvidence: 0,
    needsInformation: 0,
    notRequested: 0,
  };
  for (const rule of scopedRules) {
    const kind = previousResultOf(rule);
    if (kind === PREVIOUS_RESULT_KINDS.COMPLIANT) {
      summary.compliant += 1;
      summary.withResult += 1;
    } else if (kind === PREVIOUS_RESULT_KINDS.NON_COMPLIANT) {
      summary.nonCompliant += 1;
      summary.withResult += 1;
    } else if (kind === PREVIOUS_RESULT_KINDS.INSUFFICIENT_EVIDENCE) {
      summary.insufficientEvidence += 1;
      summary.withResult += 1;
    } else if (kind === PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION)
      summary.needsInformation += 1;
    else if (includeOtherResults && rule.decisionId) {
      // A current accepted decision can record applicability or uncertainty without a compliance verdict.
      summary.otherResults = (summary.otherResults ?? 0) + 1;
      summary.withResult += 1;
    } else summary.notRequested += 1;
  }
  return summary;
}
