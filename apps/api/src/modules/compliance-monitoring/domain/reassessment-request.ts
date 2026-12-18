import {
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_NEW_RULE_SCOPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentPreviewRequest,
} from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  type ComplianceChangeEventKind,
} from "@lcsp/contracts/compliance-monitoring";

import { repositoryChangePayloadSchema } from "../schemas/repository-change-payload.schema.js";

/** A repository the baseline assessment pinned, keyed the way the monitor's events refer to it. */
export interface BaselinePin {
  repositoryKey: string;
  baseRepositorySnapshotId: string;
}

/** What a set of open events asks a reassessment to cover. */
export interface EventScope {
  /** Exact target commit per repository key, from the repository-change events. */
  targetCommits: Record<string, string>;
  /** True when any event concerns the legal rule set. */
  legalChanged: boolean;
}

/** The repository-change kind; every other plannable kind is a legal change. */
const CODE_KINDS: readonly ComplianceChangeEventKind[] = [
  COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
];
const LEGAL_KINDS: readonly ComplianceChangeEventKind[] = [
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_EFFECT_BECAME_APPLICABLE,
];

/**
 * Business purpose: Tell whether a change event is one a reassessment can be planned for, so reserved kinds nobody
 * produces yet never start a reassessment by accident.
 * Business rules:
 * - Only repository-change and legal change events are plannable.
 * Execution flow:
 * 1. Check the kind against the plannable sets.
 * Failure cases:
 * - None; an unknown or reserved kind is simply not plannable.
 * Side effects:
 * - Pure; no persistence.
 */
export function isPlannableKind(kind: ComplianceChangeEventKind): boolean {
  return CODE_KINDS.includes(kind) || LEGAL_KINDS.includes(kind);
}

/**
 * Business purpose: Combine the open events of one monitor into the single scope of one reassessment, so a Git change
 * and a legal change that arrive together are assessed and billed once.
 * Business rules:
 * - Repository events contribute their exact target commits; when several events name the same repository the last one
 *   in the given order wins (events are passed oldest first).
 * - Any legal event makes the reassessment use the latest approved rule set.
 * - A repository-change payload that does not parse contributes nothing.
 * Execution flow:
 * 1. Walk the events, collecting target commits and the legal flag.
 * Failure cases:
 * - None; an unparsable payload is skipped instead of failing the whole merge.
 * Side effects:
 * - Pure; no persistence.
 */
export function scopeOfEvents(
  events: ReadonlyArray<{ kind: ComplianceChangeEventKind; payload: unknown }>,
): EventScope {
  const targetCommits: Record<string, string> = {};
  let legalChanged = false;
  for (const event of events) {
    if (CODE_KINDS.includes(event.kind)) {
      const parsed = repositoryChangePayloadSchema.safeParse(event.payload);
      if (!parsed.success) continue;
      for (const [key, pair] of Object.entries(parsed.data.repositories)) {
        targetCommits[key] = pair.targetCommit;
      }
    } else if (LEGAL_KINDS.includes(event.kind)) {
      legalChanged = true;
    }
  }
  return { targetCommits, legalChanged };
}

/**
 * Business purpose: Build the preview request of a monitored reassessment from the exact commits the monitor observed,
 * so the customer approves, and the system executes, the commits that were actually seen rather than whatever the
 * branch points to later.
 * Business rules:
 * - Every baseline repository is named once. A repository with an observed change uses an exact commit selector (never
 *   a branch, never the default branch); every other repository keeps its baseline commit.
 * - The legal basis is the baseline's rule set for code-only changes and the latest approved rule set when a legal event
 *   is involved.
 * - The scope is the baseline's previously selected rules, the mode is incremental, and earlier business answers are
 *   offered for confirmation rather than asked again.
 * Execution flow:
 * 1. Map each baseline pin to an exact-commit or same-commit selector.
 * 2. Choose the legal version and attach the fixed scope and mode.
 * Failure cases:
 * - None; the preview itself rejects what cannot be planned.
 * Side effects:
 * - Pure; no persistence.
 */
export function buildReassessmentPreviewRequest(
  pins: readonly BaselinePin[],
  scope: EventScope,
): ReassessmentPreviewRequest {
  return {
    repositories: pins.map((pin) => {
      const commitSha = scope.targetCommits[pin.repositoryKey];
      return {
        baseRepositorySnapshotId: pin.baseRepositorySnapshotId,
        selector: commitSha
          ? { type: REASSESSMENT_SELECTOR_TYPES.COMMIT, commitSha }
          : { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
      };
    }),
    legalVersion: {
      type: scope.legalChanged
        ? REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED
        : REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET,
    },
    scope: {
      type: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
      rules: [],
    },
    businessContextMode: REASSESSMENT_BUSINESS_CONTEXT_MODES.CONFIRM_PREVIOUS,
    executionMode: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
    newRuleScope: REASSESSMENT_NEW_RULE_SCOPES.NOTIFY_ONLY,
  };
}
