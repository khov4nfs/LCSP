import type {
  AssessmentEvidenceType,
  CodeChangeClass,
  CodeImpactReason,
  CodeRuleVerdict,
  ChangeSetIncompleteReason,
  GraphImpactStatus,
  ReassessmentRulePlanEntry,
} from "@lcsp/contracts/assessment-domain";
import type { CompareStatus } from "../../../github-integration/domain/repository-change-set.js";

/** One piece of evidence a base decision cited (source excerpt or repository document). */
export interface GoldEvidence {
  type: AssessmentEvidenceType;
  repositoryKey: string;
  path: string;
  /** Source excerpts only: 1-based inclusive range into the BASE file. The excerpt hash is derived from it. */
  startLine?: number;
  endLine?: number;
}

/** What a base decision searched (the SEARCH_COVERAGE evidence). */
export interface GoldCoverage {
  repositoryKey: string;
  scopes: Array<{ kind: string; path: string }>;
  queries: Array<{ query: string; matches: string[] }>;
}

export interface GoldDecision {
  ruleId: string;
  evidence: GoldEvidence[];
  coverage: GoldCoverage[];
  factIds: string[];
}

/** How the provider's Compare answer is shaped for one repository. */
export interface GoldCompare {
  /** GitHub relation of head to base; default `ahead`. */
  status?: CompareStatus;
  /** The provider returned no page at all. */
  unavailable?: boolean;
  /** Files GitHub reports without a patch and with zero additions and deletions (binary). */
  binaryFiles?: string[];
  /** Text files whose patch the provider omitted although lines changed (too large). */
  omitPatchFor?: string[];
  /** Override of the 300-file Compare cap, to exercise the limit with a small corpus. */
  fileLimit?: number;
}

/** One file of a repository, as a graph result names it. */
export interface GoldGraphFile {
  repositoryKey: string;
  path: string;
}

/**
 * A hand-authored result of the dependency-graph analysis of one repository. The files are written by the author of the
 * case from the scenario (which code can reach which), not produced by the code under test.
 */
export interface GoldGraph {
  status: GraphImpactStatus;
  /** Files the analysis reports as possibly affected (changed files, their callers, callees and importers). */
  affectedFiles?: GoldGraphFile[];
  /** Changed files the analysis could not resolve. */
  unresolvedFiles?: GoldGraphFile[];
}

export interface GoldRepository {
  key: string;
  /** False when the repository stays on the same commit (no change set, not analysed). Default true. */
  changed?: boolean;
  base: { files: Record<string, string> };
  target: { files: Record<string, string> };
  /** Paths renamed between the commits; a rename keeps the content found under `to` in the target files. */
  renames?: Array<{ from: string; to: string }>;
  compare?: GoldCompare;
  /** Dependency-graph answer of the (Stage B) expander; absent or null means the Stage A null expander. */
  graph?: GoldGraph | null;
}

export interface GoldRuleExpectation {
  /** Hand-authored code verdict (D3). */
  verdict: CodeRuleVerdict;
  reasons: CodeImpactReason[];
  /** Hand-authored planner action after the legal/code merge (D4). */
  action: ReassessmentRulePlanEntry["action"];
  rebindRequired: boolean;
  /** Whether ENFORCED may carry the decision to the target commit instead of running Root. */
  reuse: boolean;
  /** The failure codes the reuse validator must report when the rule is a REVALIDATE entry that is not reused. */
  failureCodes?: string[];
  /** Where cited source excerpts must be re-located in the target when the rule is reused. */
  rebinding?: Array<{
    repositoryKey: string;
    path: string;
    startLine: number;
    endLine: number;
  }>;
  /** Whether the change can truly alter the rule's outcome, judged by the author of the fixture. */
  truthImpacted: boolean;
}

export interface GoldCase {
  id: string;
  /** Row of the acceptance table in the Task A8 brief this case belongs to. */
  row: string;
  description: string;
  /** Known limitation or conservative choice the expected values encode. */
  notes?: string;
  repositories: GoldRepository[];
  decisions: GoldDecision[];
  expected: {
    changeSets: Record<
      string,
      { complete: boolean; incompleteReasons: ChangeSetIncompleteReason[] }
    >;
    fileClasses: Record<string, Record<string, CodeChangeClass>>;
    newCapabilitySignals: string[];
    perRule: Record<string, GoldRuleExpectation>;
    /** Rules whose reuse would be unsound or unprovable under the plan's decisions. */
    mustNotReuse: string[];
    /** Rules the Root has to run (again) after a failed gateway call; only where the case pins it. */
    rootRuns?: string[];
  };
}
