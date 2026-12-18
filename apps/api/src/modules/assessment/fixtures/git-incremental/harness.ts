import { readdirSync, readFileSync } from "node:fs";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_BASIS_FINDINGS,
  RULE_DECISION_BASIS_KINDS,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  CODE_CHANGE_CLASSES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  GRAPH_IMPACT_STATUSES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  REASSESSMENT_RULE_ACTIONS,
  RULE_LINEAGE_RELATIONSHIPS,
  RULE_LINEAGE_VERIFICATION_STATES,
  type CodeReuseMode,
  type LegalDependencyManifest,
  type ReassessmentRulePlanEntry,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import { computeLegalDependencyDigest } from "../../../compliance-rule-set/domain/legal-dependency-manifest.js";
import {
  COMPARE_FILE_STATUSES,
  COMPARE_STATUSES,
  normalizeComparePages,
  type GitHubCompareFile,
} from "../../../github-integration/domain/repository-change-set.js";
import { classifiableFiles } from "../../application/services/reassessment-code-impact.service.js";
import {
  analyzeCodeImpact,
  changeSetTouchedPaths,
  type CodeImpactRepositoryInput,
  type DependencyManifestContent,
  type GraphImpactResult,
} from "../../domain/code-impact.js";
import {
  classifyChangedFile,
  supportsCosmeticComparison,
} from "../../domain/change-classifier.js";
import {
  validateDecisionReuse,
  type EvidenceRebinding,
  type ReuseCandidate,
} from "../../domain/decision-reuse.js";
import {
  buildDecisionTechnicalManifest,
  type TechnicalManifestEvidence,
} from "../../domain/decision-technical-manifest.js";
import { deterministicUuid, sha256Hex } from "../../domain/domain-ids.js";
import {
  excerptSha256,
  rebindSourceEvidence,
} from "../../domain/evidence-rebinder.js";
import { pythonSplitlines } from "../../domain/python-splitlines.js";
import { planReassessmentRules } from "../../domain/reassessment-planner.js";
import { CLASSIFIABLE_FILE_STATUSES } from "../../types/change-classifier.types.js";
import type {
  GoldCase,
  GoldDecision,
  GoldEvidence,
  GoldRepository,
} from "./types.js";

/** What the real pure pipeline produced for one rule of one case. */
export interface RuleOutcome {
  verdict: ReassessmentRulePlanEntry["codeVerdict"] | null;
  reasons: string[];
  action: ReassessmentRulePlanEntry["action"];
  rebindRequired: boolean;
  reuse: boolean;
  failureCodes: string[];
  rebinding: Array<{
    repositoryKey: string;
    path: string;
    startLine: number;
    endLine: number;
  }>;
}

export interface CaseOutcome {
  changeSets: Record<string, RepositoryChangeSet>;
  fileClasses: Record<string, Record<string, string>>;
  newCapabilitySignals: string[];
  perRule: Record<string, RuleOutcome>;
}

const DEFAULT_FILE_LIMIT = 300;
const PACKAGE_MANIFEST = "package.json";

/**
 * Business purpose: Load the hand-authored gold cases of the git incremental acceptance matrix.
 * Business rules:
 * - Every `*.json` file of the fixture directory is one case, in file-name order so runs are reproducible.
 * Execution flow:
 * 1. List and parse the JSON files.
 * Failure cases:
 * - A malformed file throws, failing the suite loudly instead of silently shrinking the corpus.
 * Side effects:
 * - Reads fixture files; no persistence.
 */
export function loadGoldCases(): GoldCase[] {
  const directory = new URL("./", import.meta.url);
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map(
      (name) =>
        JSON.parse(readFileSync(new URL(name, directory), "utf8")) as GoldCase,
    );
}

/**
 * Business purpose: Turn the two file trees of one repository into the provider's Compare answer, so the real change-set
 * normalizer decides what changed.
 * Business rules:
 * - Paths only in the target are added, only in the base removed, in both with different text modified; declared renames
 *   are renames (identical when the bytes are equal).
 * - Binary files carry no patch and no line counts, like GitHub reports them; omitted patches carry line counts.
 * Execution flow:
 * 1. Compare the trees, build one compare file per changed path, wrap them in one page.
 * Failure cases:
 * - None; an `unavailable` repository yields no page at all.
 * Side effects:
 * - Pure function.
 */
function comparePages(repository: GoldRepository) {
  const compare = repository.compare ?? {};
  if (compare.unavailable) return [];
  const renamedFrom = new Set(
    (repository.renames ?? []).map(({ from }) => from),
  );
  const renamedTo = new Set((repository.renames ?? []).map(({ to }) => to));
  const binary = new Set(compare.binaryFiles ?? []);
  const omitted = new Set(compare.omitPatchFor ?? []);
  const lineCount = (text: string) => pythonSplitlines(text).length;
  const file = (
    filename: string,
    status: GitHubCompareFile["status"],
    additions: number,
    deletions: number,
    extra: Partial<GitHubCompareFile> = {},
  ): GitHubCompareFile => {
    const isBinary = binary.has(filename);
    return {
      filename,
      status,
      additions: isBinary ? 0 : additions,
      deletions: isBinary ? 0 : deletions,
      changes: isBinary ? 0 : additions + deletions,
      ...(isBinary || omitted.has(filename)
        ? {}
        : { patch: `@@ -1,${deletions} +1,${additions} @@\n+changed` }),
      ...extra,
    };
  };
  const files: GitHubCompareFile[] = [];
  const base = repository.base.files;
  const target = repository.target.files;
  for (const path of Object.keys(target)) {
    if (renamedTo.has(path)) continue;
    const before = base[path];
    const after = target[path];
    if (before === undefined) {
      files.push(file(path, COMPARE_FILE_STATUSES.added, lineCount(after), 0));
    } else if (before !== after) {
      files.push(
        file(
          path,
          COMPARE_FILE_STATUSES.modified,
          lineCount(after),
          lineCount(before),
        ),
      );
    }
  }
  for (const path of Object.keys(base)) {
    if (renamedFrom.has(path) || path in target) continue;
    files.push(
      file(path, COMPARE_FILE_STATUSES.removed, 0, lineCount(base[path])),
    );
  }
  for (const { from, to } of repository.renames ?? []) {
    const identical = base[from] === target[to];
    files.push(
      file(
        to,
        COMPARE_FILE_STATUSES.renamed,
        identical ? 0 : lineCount(target[to]),
        identical ? 0 : lineCount(base[from]),
        { previousFilename: from },
      ),
    );
  }
  return [
    {
      status: compare.status ?? COMPARE_STATUSES.ahead,
      mergeBaseSha: null,
      totalCommits: 1,
      files,
    },
  ];
}

const commitOf = (caseId: string, repositoryKey: string, side: string) =>
  sha256Hex(`${caseId}:${repositoryKey}:${side}`).slice(0, 40);

/**
 * Business purpose: Classify the changed files of one repository with the production classifier, reading text exactly
 * where production reads it, so the corpus exercises the same decisions as a real preview.
 * Business rules:
 * - Only a patched modification of a language with a canonical form is read (old and new text); every other file is
 *   classified from its path and status alone.
 * - A changed `package.json` additionally yields the manifest texts for advisory capability signals; other dependency
 *   manifests are reported unread.
 * Execution flow:
 * 1. Map the change set to classifiable files, attach text where production would read it, classify.
 * Failure cases:
 * - None; missing text yields UNKNOWN exactly as in production.
 * Side effects:
 * - Pure function.
 */
function classifyRepository(
  repository: GoldRepository,
  changeSet: RepositoryChangeSet,
  graph: GraphImpactResult | null,
): CodeImpactRepositoryInput {
  const files = classifiableFiles(changeSet).map((file) => {
    const readable =
      file.status === CLASSIFIABLE_FILE_STATUSES.MODIFIED &&
      file.patchAvailable &&
      supportsCosmeticComparison(file.path);
    return classifyChangedFile(
      readable
        ? {
            ...file,
            oldContent: repository.base.files[file.path],
            newContent: repository.target.files[file.path],
          }
        : file,
    );
  });
  const dependencyManifests: DependencyManifestContent[] = files
    .filter(
      (file) =>
        file.changeClass === CODE_CHANGE_CLASSES.DEPENDENCY &&
        !changeSet.deletedFiles.includes(file.path),
    )
    .map((file) => {
      const isPackage =
        (file.path.split("/").pop() ?? "").toLowerCase() === PACKAGE_MANIFEST;
      return {
        path: file.path,
        oldContent: isPackage
          ? (repository.base.files[file.path] ?? null)
          : null,
        newContent: isPackage
          ? (repository.target.files[file.path] ?? null)
          : null,
      };
    });
  return {
    repositoryKey: repository.key,
    changeSet,
    files,
    graph,
    dependencyManifests,
  };
}

/**
 * Business purpose: Build the persisted evidence rows a gold decision stands for, with real excerpt hashes of the base
 * files, so the technical manifest and the reuse validator see what a Root run would have recorded.
 * Business rules:
 * - A source excerpt hashes the cited base lines with Python line semantics; a document and a search record carry
 *   fixed provenance. Every row is ACCEPTED on its repository's base commit.
 * Execution flow:
 * 1. Map each cited evidence and each coverage record to a row with a deterministic id.
 * Failure cases:
 * - A cited path that does not exist in the base files throws: the fixture is wrong.
 * Side effects:
 * - Pure function.
 */
function evidenceRows(
  caseId: string,
  decision: GoldDecision,
  repositories: readonly GoldRepository[],
): Array<TechnicalManifestEvidence> {
  const repository = (key: string) => {
    const found = repositories.find((entry) => entry.key === key);
    if (!found) throw new Error(`Unknown repository ${key} in ${caseId}`);
    return found;
  };
  const cited = decision.evidence.map(
    (item: GoldEvidence, index): TechnicalManifestEvidence => {
      const repo = repository(item.repositoryKey);
      const text = repo.base.files[item.path];
      if (text === undefined) {
        throw new Error(`${caseId}: ${item.path} is not a base file`);
      }
      const common = {
        evidenceId: deterministicUuid(
          `${caseId}:${decision.ruleId}:evidence:${index}`,
        ),
        state: ASSESSMENT_RECORD_STATES.ACCEPTED,
        repositoryKey: item.repositoryKey,
        repositoryCommit: commitOf(caseId, item.repositoryKey, "base"),
      };
      if (item.type === ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT) {
        return {
          ...common,
          type: item.type,
          contentSha256: `sha256:${sha256Hex(text)}`,
          payload: {
            path: item.path,
            snapshotId: "snapshot-1",
            locator: { kind: "PDF_PAGE", page: 1 },
            originalSha256: `sha256:${sha256Hex(text)}`,
            extractor: "pypdf/4.0.0/lcsp-document-evidence-v1",
          },
        };
      }
      const startLine = item.startLine ?? 1;
      const endLine = item.endLine ?? startLine;
      return {
        ...common,
        type: item.type,
        contentSha256: excerptSha256(
          pythonSplitlines(text),
          startLine,
          endLine,
        ),
        payload: { path: item.path, startLine, endLine },
      };
    },
  );
  const searched = decision.coverage.map(
    (item, index): TechnicalManifestEvidence => ({
      evidenceId: deterministicUuid(
        `${caseId}:${decision.ruleId}:coverage:${index}`,
      ),
      type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
      state: ASSESSMENT_RECORD_STATES.ACCEPTED,
      repositoryKey: item.repositoryKey,
      repositoryCommit: commitOf(caseId, item.repositoryKey, "base"),
      contentSha256: `sha256:${sha256Hex(`coverage:${decision.ruleId}:${index}`)}`,
      payload: {
        scopes: item.scopes,
        queries: item.queries.map(({ query, matches }) => ({
          tool: "rg",
          query,
          resultCount: matches.length,
          truncated: false,
          matches: matches.map((path) => ({ path })),
        })),
        inspectedEntryPoints: [],
        knownGaps: [],
        directSourceFallbacks: [],
      },
    }),
  );
  return [...cited, ...searched];
}

/**
 * Business purpose: Express a gold decision as the stored decision JSON the reuse validator parses, citing every row.
 * Business rules:
 * - All evidence is referenced so the explicit dependency ledger equals the decision's references.
 * Execution flow:
 * 1. Reference every evidence row and parse the result with the contract schema.
 * Failure cases:
 * - An invalid fixture decision throws through the schema.
 * Side effects:
 * - Pure function.
 */
function storedDecision(
  ruleId: string,
  rows: readonly TechnicalManifestEvidence[],
  commit: string,
) {
  const references = rows.map(({ evidenceId }) => ({
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId,
  }));
  return ruleDecisionSchema.parse({
    assessmentRuleId: ruleId,
    assessmentRuleVersion: "1",
    scopeId: "scope-1",
    ruleSetVersionId: deterministicUuid("rule-set"),
    repositorySnapshotId: deterministicUuid("snapshot"),
    repositoryCommit: commit,
    caseRevision: 1,
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    legalContextRefs: [{ legalContextId: "LR-1" }],
    rationale: "The source verifies the obligation.",
    references,
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "Source evidence supports this result.",
        references: references.slice(0, 1),
      },
    ],
    applicabilityBasis: [
      {
        legalRequirementId: "LR-1",
        kind: RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION,
        index: 0,
        finding: RULE_DECISION_BASIS_FINDINGS.ESTABLISHED,
        rationale: "Repository evidence supports applicability.",
        references: references.slice(0, 1),
      },
    ],
  });
}

/** Unchanged legal law for one rule: the same manifest on both sides, so only the code decides. */
function legalManifest(ruleId: string): LegalDependencyManifest {
  const data = {
    assessmentRuleId: ruleId,
    primaryProvisions: [
      { documentId: "law", locator: "Art. 1", contentSha256: "first" },
    ],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: "2026-12-14",
    effectPolicyRevision: "legal-effect-v1",
    semanticClosureDigest: "closure",
    effectiveContentDigest: "wording",
    incomingRelationsDigest: "relations",
    ruleContentDigest: "packet",
    completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    incompleteReasons: [],
  } satisfies Omit<LegalDependencyManifest, "dependencyDigest">;
  return { ...data, dependencyDigest: computeLegalDependencyDigest(data) };
}

/**
 * Business purpose: Find where each cited source excerpt of a decision now lives in the target commit, exactly as the
 * reuse service proves it, so the corpus decides reuse with the same evidence the service would have.
 * Business rules:
 * - Only identical renames are followed; the target file is read at the resolved path and the excerpt hash must match
 *   at the old position or at exactly one other window.
 * - Evidence on an unchanged repository needs no rebinding.
 * Execution flow:
 * 1. For each source evidence on a changed repository, run the real rebinder against the target text.
 * Failure cases:
 * - A missing target file or a failed rebinding simply yields no entry, so validation later rejects the reuse.
 * Side effects:
 * - Pure function.
 */
function rebindingsFor(
  rows: readonly TechnicalManifestEvidence[],
  repositories: readonly GoldRepository[],
  changeSets: ReadonlyMap<string, RepositoryChangeSet>,
): EvidenceRebinding[] {
  const found: EvidenceRebinding[] = [];
  for (const row of rows) {
    if (row.type !== ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE) continue;
    const changeSet = changeSets.get(row.repositoryKey ?? "");
    const repository = repositories.find(
      ({ key }) => key === row.repositoryKey,
    );
    if (!changeSet || !repository) continue;
    const payload = row.payload as {
      path: string;
      startLine: number;
      endLine: number;
    };
    const renameMap = new Map(
      changeSet.renamedFiles
        .filter(({ identical }) => identical)
        .map(({ oldPath, newPath }) => [oldPath, newPath]),
    );
    const targetPath = renameMap.get(payload.path) ?? payload.path;
    const targetContent = repository.target.files[targetPath];
    if (targetContent === undefined) continue;
    const result = rebindSourceEvidence({
      evidence: {
        path: payload.path,
        startLine: payload.startLine,
        endLine: payload.endLine,
        excerptSha256: row.contentSha256,
      },
      targetContent,
      targetPath,
      renameMap,
      sourcePathPrefix: null,
    });
    if (result.ok) {
      found.push({
        baseEvidenceId: row.evidenceId,
        path: result.path,
        startLine: result.startLine,
        endLine: result.endLine,
      });
    }
  }
  return found;
}

/**
 * Business purpose: Run the whole Stage A pipeline over one gold case with the production pure code, so the corpus
 * measures the system's real verdicts, actions and reuse decisions rather than a model of them.
 * Business rules:
 * - Change sets come from the real normalizer, classes from the real classifier, verdicts from `analyzeCodeImpact`,
 *   actions from `planReassessmentRules` and reuse from `validateDecisionReuse` with evidence re-located by the real
 *   rebinder (only for CLEAN and REBIND_REQUIRED verdicts, as in the reuse service).
 * - Only REVALIDATE entries are ever seeded for reuse, as in the reuse service.
 * Execution flow:
 * 1. Normalize and classify each changed repository; build manifests from the base decisions.
 * 2. Analyze impact, plan the rules, then validate reuse per planned rule.
 * Failure cases:
 * - An inconsistent fixture throws; the production code itself never throws here.
 * Side effects:
 * - Pure function.
 */
export function evaluateCase(
  gold: GoldCase,
  mode: CodeReuseMode = CODE_REUSE_MODES.ENFORCED,
): CaseOutcome {
  const changeSets = new Map<string, RepositoryChangeSet>();
  const inputs: CodeImpactRepositoryInput[] = [];
  for (const repository of gold.repositories) {
    if (repository.changed === false) continue;
    const changeSet = normalizeComparePages({
      repositoryKey: repository.key,
      baseCommit: commitOf(gold.id, repository.key, "base"),
      targetCommit: commitOf(gold.id, repository.key, "target"),
      pages: comparePages(repository),
      fileLimit: repository.compare?.fileLimit ?? DEFAULT_FILE_LIMIT,
      sourcePathPrefix: null,
    });
    changeSets.set(repository.key, changeSet);
    const graph: GraphImpactResult | null = repository.graph
      ? {
          status: repository.graph.status,
          affectedFiles: repository.graph.affectedFiles ?? [],
          unresolvedFiles: repository.graph.unresolvedFiles ?? [],
          // Production pins no digest while the analysis is PENDING.
          digest:
            repository.graph.status === GRAPH_IMPACT_STATUSES.PENDING
              ? null
              : `sha256:${sha256Hex(`graph:${gold.id}:${repository.key}`)}`,
        }
      : null;
    inputs.push(classifyRepository(repository, changeSet, graph));
  }

  const rowsByRule = new Map(
    gold.decisions.map((decision) => [
      decision.ruleId,
      evidenceRows(gold.id, decision, gold.repositories),
    ]),
  );
  const manifests = new Map(
    gold.decisions.map((decision) => [
      decision.ruleId,
      buildDecisionTechnicalManifest({
        assessmentRuleId: decision.ruleId,
        decisionId: deterministicUuid(`${gold.id}:${decision.ruleId}:decision`),
        pins: {},
        evidence: rowsByRule.get(decision.ruleId) ?? [],
        factIds: decision.factIds,
      }),
    ]),
  );
  const analysis = analyzeCodeImpact({
    repositories: inputs,
    // Every repository of the assessment counts, changed or not: a graph cannot see across them (R9).
    assessmentRepositoryCount: gold.repositories.length,
    manifests,
    selectedRuleIds: gold.decisions.map(({ ruleId }) => ruleId),
  });
  const verdicts = new Map(
    analysis.verdicts.map((entry) => [entry.assessmentRuleId, entry]),
  );
  const plan = planReassessmentRules({
    rules: gold.decisions.map(({ ruleId }) => ({
      assessmentRuleId: ruleId,
      lineage: {
        relationship: RULE_LINEAGE_RELATIONSHIPS.UNCHANGED,
        verificationState: RULE_LINEAGE_VERIFICATION_STATES.AUTO_VERIFIED,
      },
      baseManifest: legalManifest(ruleId),
      targetManifest: legalManifest(ruleId),
      baseDecisionId: deterministicUuid(`${gold.id}:${ruleId}:decision`),
      codeVerdict: verdicts.get(ruleId) ?? null,
    })),
    removed: [],
    codeImpact: { analyzed: true },
  });

  const repositoriesForReuse = gold.repositories.map((repository) => {
    const changeSet = changeSets.get(repository.key);
    return {
      repositoryKey: repository.key,
      changed: repository.changed !== false,
      previousCommit: commitOf(gold.id, repository.key, "base"),
      targetCommit:
        repository.changed === false
          ? commitOf(gold.id, repository.key, "base")
          : commitOf(gold.id, repository.key, "target"),
      changedPaths: changeSet ? changeSetTouchedPaths(changeSet) : undefined,
    };
  });
  const everyChangedRepositoryProven = repositoriesForReuse.every(
    ({ changed, changedPaths }) => !changed || Array.isArray(changedPaths),
  );

  const perRule: Record<string, RuleOutcome> = {};
  for (const entry of plan) {
    const rows = rowsByRule.get(entry.assessmentRuleId) ?? [];
    const verdict = entry.codeVerdict ?? null;
    const rebindable =
      mode === CODE_REUSE_MODES.ENFORCED &&
      everyChangedRepositoryProven &&
      (verdict === CODE_RULE_VERDICTS.CLEAN ||
        verdict === CODE_RULE_VERDICTS.REBIND_REQUIRED);
    const rebinding = rebindable
      ? rebindingsFor(rows, gold.repositories, changeSets)
      : [];
    const manifest = legalManifest(entry.assessmentRuleId);
    const baseCommit = commitOf(
      gold.id,
      gold.repositories[0]?.key ?? "",
      "base",
    );
    const candidate: ReuseCandidate = {
      baseDecision: {
        decisionId: deterministicUuid(
          `${gold.id}:${entry.assessmentRuleId}:decision`,
        ),
        state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
        dependencyGraphComplete: true,
        assessmentRuleVersion: "1",
        decision: storedDecision(entry.assessmentRuleId, rows, baseCommit),
        evidenceDependencyIds: rows.map(({ evidenceId }) => evidenceId),
        factDependencyIds: [],
      },
      baseManifest: manifest,
      targetManifest: manifest,
      planDependencyDigest: manifest.dependencyDigest,
      repositories: repositoriesForReuse,
      baseEvidence: rows.map((row) => ({
        evidenceId: row.evidenceId,
        state: row.state,
        repositoryKey: row.repositoryKey,
        repositoryCommit: row.repositoryCommit,
        contentSha256: row.contentSha256,
        type: row.type,
        payload: row.payload,
      })),
      codeVerdict: verdict,
      reuseMode: mode,
      evidenceRebinding: rebindable ? rebinding : null,
    };
    const check = validateDecisionReuse(candidate);
    const seeded = entry.action === REASSESSMENT_RULE_ACTIONS.REVALIDATE;
    perRule[entry.assessmentRuleId] = {
      verdict,
      reasons: entry.codeReasons ?? [],
      action: entry.action,
      rebindRequired: entry.rebindRequired ?? false,
      reuse: seeded && check.ok,
      failureCodes: !check.ok ? check.failures : [],
      rebinding: rebinding.map((item) => ({
        repositoryKey:
          rows.find(({ evidenceId }) => evidenceId === item.baseEvidenceId)
            ?.repositoryKey ?? "",
        path: item.path,
        startLine: item.startLine,
        endLine: item.endLine,
      })),
    };
  }

  return {
    changeSets: Object.fromEntries(changeSets),
    fileClasses: Object.fromEntries(
      inputs.map(({ repositoryKey, files }) => [
        repositoryKey,
        Object.fromEntries(
          files.map(({ path, changeClass }) => [path, changeClass]),
        ),
      ]),
    ),
    newCapabilitySignals: analysis.newCapabilitySignals,
    perRule,
  };
}
