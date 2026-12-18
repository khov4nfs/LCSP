import {
  CODE_CHANGE_CLASSES,
  CODE_IMPACT_POLICY_REVISION,
  CODE_IMPACT_REASONS,
  CODE_RULE_VERDICTS,
  GRAPH_IMPACT_STATUSES,
  type CodeChangeClass,
  type CodeImpact,
  type CodeImpactReason,
  type CodeReuseMode,
  type DecisionTechnicalManifest,
  type GraphImpactStatus,
  type RepositoryChangeSet,
  type RuleCodeVerdict,
} from "@lcsp/contracts/assessment-domain";
import { NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL } from "../config/new-capability-signals.config.js";
import type { ClassifiedFile } from "../types/change-classifier.types.js";
import { detectNewCapabilitySignals } from "./change-classifier.js";
import { canonicalJson, sha256Hex } from "./domain-ids.js";

/** A file path inside one repository of the assessment. */
export interface RepositoryFilePath {
  repositoryKey: string;
  path: string;
}

/**
 * Result of a dependency-graph expansion for one repository (Stage B). Null means no graph was asked for
 * (NOT_REQUESTED); a PENDING result means it was asked for but is not computed yet. Neither can scope a behavioural
 * change, which then impacts every rule (Stage A policy).
 */
export interface GraphImpactResult {
  /** Only RESOLVED may narrow impact; UNRESOLVED makes affected rules UNKNOWN; PENDING behaves like no graph. */
  status: GraphImpactStatus;
  affectedFiles: RepositoryFilePath[];
  unresolvedFiles: RepositoryFilePath[];
  /** Digest of the stored analysis result; null exactly while PENDING. */
  digest: string | null;
}

/** One changed repository whose behavioural change a dependency graph may scope. */
export interface CodeImpactExpansionRequest {
  repositoryKey: string;
  baseCommit: string;
  targetCommit: string;
  changeSet: RepositoryChangeSet;
  /** The owner's connection to the repository, used by the graph worker to read both commits. */
  connectionId: string;
  repositoryFullName: string;
  sourcePathPrefix: string | null;
}

/** A dependency manifest whose old and new text was (or could not be) read for advisory capability signals. */
export interface DependencyManifestContent {
  path: string;
  /** Null when the manifest did not exist before (added file). */
  oldContent: string | null;
  /** Null when the new text could not be read; reported as an unparsed manifest. */
  newContent: string | null;
}

export interface CodeImpactRepositoryInput {
  repositoryKey: string;
  changeSet: RepositoryChangeSet;
  files: ClassifiedFile[];
  graph: GraphImpactResult | null;
  /** Changed dependency manifests, used only for advisory new-capability signals. */
  dependencyManifests?: DependencyManifestContent[];
}

export interface CodeImpactInput {
  /** The changed repositories of the assessment. */
  repositories: CodeImpactRepositoryInput[];
  /**
   * Number of repositories of the whole assessment, changed or not. More than one disables graph narrowing (R9): the
   * graph worker cannot see calls across repositories. Absent means the listed repositories are all of them.
   */
  assessmentRepositoryCount?: number;
  /** By assessmentRuleId, only rules that have a base decision. */
  manifests: Map<string, DecisionTechnicalManifest>;
  selectedRuleIds: string[];
}

export type CodeImpactRepositoryBlock = CodeImpact["repositories"][number];

export interface CodeImpactAnalysis {
  verdicts: RuleCodeVerdict[];
  repositories: CodeImpactRepositoryBlock[];
  newCapabilitySignals: string[];
}

/**
 * Expands behavioural changes through a dependency graph. Stage B binds the Graphify-backed expander (cached analysis
 * or PENDING); the null expander (no graph) remains for tests and tools.
 */
export interface CodeImpactExpander {
  expand(input: {
    ownerId: string;
    /** The base assessment of the plan being previewed. */
    assessmentId: string;
    correlationId: string;
    repositories: CodeImpactExpansionRequest[];
  }): Promise<Map<string, GraphImpactResult | null>>;
}

export const CODE_IMPACT_EXPANDER = Symbol("CODE_IMPACT_EXPANDER");

/**
 * Business purpose: Tell whether a repository's graph analysis has concluded, so only a finished analysis can change a
 * verdict and a pending or missing one keeps the conservative Stage A policy.
 * Business rules:
 * - RESOLVED and UNRESOLVED are conclusions; no graph, NOT_REQUESTED and PENDING are not.
 * Execution flow:
 * 1. Check the status of the graph result.
 * Failure cases:
 * - None: a missing graph is simply not concluded.
 * Side effects:
 * - Pure function.
 */
export function graphConcluded(
  graph: GraphImpactResult | null | undefined,
): graph is GraphImpactResult {
  return (
    graph?.status === GRAPH_IMPACT_STATUSES.RESOLVED ||
    graph?.status === GRAPH_IMPACT_STATUSES.UNRESOLVED
  );
}

// Classes that change behaviour of every rule no matter where they are, in reporting order.
const BROAD_CLASS_REASONS: ReadonlyArray<
  readonly [CodeChangeClass, CodeImpactReason]
> = [
  [
    CODE_CHANGE_CLASSES.INFRASTRUCTURE,
    CODE_IMPACT_REASONS.CODE_INFRASTRUCTURE_CHANGED,
  ],
  [
    CODE_CHANGE_CLASSES.CONFIGURATION,
    CODE_IMPACT_REASONS.CODE_CONFIGURATION_CHANGED,
  ],
  [CODE_CHANGE_CLASSES.DEPENDENCY, CODE_IMPACT_REASONS.CODE_DEPENDENCY_CHANGED],
];

const BEHAVIOURAL_CLASSES: ReadonlySet<CodeChangeClass> = new Set([
  CODE_CHANGE_CLASSES.SOURCE,
  CODE_CHANGE_CLASSES.UNKNOWN,
]);

const LAYOUT_ONLY_CLASSES: ReadonlySet<CodeChangeClass> = new Set([
  CODE_CHANGE_CLASSES.COSMETIC,
  CODE_CHANGE_CLASSES.RENAMED_IDENTICAL,
]);

/** One changed file with every path it touches (a rename touches its old and its new path). */
interface TouchedFile {
  repositoryKey: string;
  changeClass: CodeChangeClass;
  paths: string[];
}

/** What a rule's decision technically relied on, with repository keys (null = every repository). */
interface RuleFootprint {
  evidence: Array<{ repositoryKey: string | null; path: string }>;
  coverageScopes: Array<{ repositoryKey: string | null; path: string }>;
  coverageMatches: Array<{ repositoryKey: string | null; path: string }>;
}

/**
 * Business purpose: Give repository paths one spelling so a cited path, a coverage scope and a changed file compare
 * equal whenever they name the same file.
 * Business rules:
 * - Backslashes become slashes, a leading `./` and trailing slashes are dropped, and `.` names the repository root
 *   (the empty path). Case is preserved because Git paths are case-sensitive.
 * Execution flow:
 * 1. Replace separators, strip the leading `./` segments and trailing slashes.
 * Failure cases:
 * - None: any string is accepted.
 * Side effects:
 * - Pure function.
 */
function normalizePath(path: string): string {
  let value = path.replaceAll("\\", "/");
  while (value.startsWith("./")) value = value.slice(2);
  value = value.replace(/\/+$/u, "");
  return value === "." ? "" : value;
}

/**
 * Business purpose: Decide whether a changed file lies inside a searched scope of a decision.
 * Business rules:
 * - The repository root scope covers every file; a directory scope covers the directory itself and everything below
 *   it; a file scope covers exactly that file.
 * Execution flow:
 * 1. Normalize both paths and compare by equality or directory prefix.
 * Failure cases:
 * - None: any two strings compare; an empty scope means the whole repository.
 * Side effects:
 * - Pure function.
 */
function scopeContains(scopePath: string, filePath: string): boolean {
  const scope = normalizePath(scopePath);
  const file = normalizePath(filePath);
  return scope === "" || file === scope || file.startsWith(`${scope}/`);
}

/**
 * Business purpose: Tell whether a footprint item recorded for one repository applies to a changed file's repository.
 * Business rules:
 * - A null repository key comes from single-repository assessments and is applied to every repository, so a key that
 *   cannot be attributed never hides an impact.
 * Execution flow:
 * 1. Compare the keys, treating null as a wildcard.
 * Failure cases:
 * - None: a null key is the legitimate single-repository case and matches every repository.
 * Side effects:
 * - Pure function.
 */
function sameRepository(
  footprintKey: string | null,
  repositoryKey: string,
): boolean {
  return footprintKey === null || footprintKey === repositoryKey;
}

/**
 * Business purpose: Turn a decision's technical manifest into the paths a code change has to be compared with.
 * Business rules:
 * - Positive evidence (source excerpts and repository documents) is matched by exact path; search coverage by scope
 *   containment and by the paths its queries matched.
 * Execution flow:
 * 1. Copy evidence paths, coverage scopes and matched paths with their repository keys.
 * Failure cases:
 * - None: the manifest is already contract-validated.
 * Side effects:
 * - Pure function.
 */
function footprintOf(manifest: DecisionTechnicalManifest): RuleFootprint {
  return {
    evidence: manifest.positiveEvidence.map(({ repositoryKey, path }) => ({
      repositoryKey,
      path,
    })),
    coverageScopes: manifest.searchCoverage.flatMap((coverage) =>
      coverage.scopes.map((scope) => ({
        repositoryKey: coverage.repositoryKey,
        path: scope.path,
      })),
    ),
    coverageMatches: manifest.searchCoverage.flatMap((coverage) =>
      coverage.matchedPaths.map((path) => ({
        repositoryKey: coverage.repositoryKey,
        path,
      })),
    ),
  };
}

/**
 * Business purpose: Tell whether a changed file is one of the files a decision cited as evidence.
 * Business rules:
 * - Any path the change touches counts, so a renamed evidence file is found under its old path.
 * Execution flow:
 * 1. Compare every touched path with every evidence path of the same repository.
 * Failure cases:
 * - None: a file outside every cited path simply does not touch the evidence.
 * Side effects:
 * - Pure function.
 */
function touchesEvidence(file: TouchedFile, footprint: RuleFootprint): boolean {
  return footprint.evidence.some(
    (item) =>
      sameRepository(item.repositoryKey, file.repositoryKey) &&
      file.paths.some(
        (path) => normalizePath(path) === normalizePath(item.path),
      ),
  );
}

/**
 * Business purpose: Tell whether a changed file lies where a decision searched, so a recorded absence or match could
 * now be different.
 * Business rules:
 * - A file inside any coverage scope, or equal to any path a coverage query matched, intersects the coverage.
 * Execution flow:
 * 1. Test every touched path against the scopes and matched paths of the same repository.
 * Failure cases:
 * - None: a file outside every scope and match simply does not touch the coverage.
 * Side effects:
 * - Pure function.
 */
function touchesCoverage(file: TouchedFile, footprint: RuleFootprint): boolean {
  return file.paths.some(
    (path) =>
      footprint.coverageScopes.some(
        (scope) =>
          sameRepository(scope.repositoryKey, file.repositoryKey) &&
          scopeContains(scope.path, path),
      ) ||
      footprint.coverageMatches.some(
        (match) =>
          sameRepository(match.repositoryKey, file.repositoryKey) &&
          normalizePath(match.path) === normalizePath(path),
      ),
  );
}

/**
 * Business purpose: List every path a stored change set touches, so reuse can prove that no change (not even a
 * cosmetic one) reached where a decision searched (D6).
 * Business rules:
 * - Added, modified, deleted, type-changed and unpatched files count, and a rename counts under its old and new path.
 * - An absent or incomplete change set proves nothing: the result is null, never an empty list.
 * Execution flow:
 * 1. Return null for an absent or incomplete set, otherwise the de-duplicated, sorted union of its paths.
 * Failure cases:
 * - None: unknown completeness is expressed as null for the caller to reject conservatively.
 * Side effects:
 * - Pure function.
 */
export function changeSetTouchedPaths(
  changeSet: RepositoryChangeSet | null | undefined,
): string[] | null {
  if (!changeSet?.complete) return null;
  return [
    ...new Set([
      ...changeSet.addedFiles,
      ...changeSet.modifiedFiles,
      ...changeSet.deletedFiles,
      ...changeSet.typeChangedFiles,
      ...changeSet.unpatchedFiles,
      ...changeSet.renamedFiles.flatMap((rename) => [
        rename.oldPath,
        rename.newPath,
      ]),
    ]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Business purpose: Tell whether any changed path lies where a decision's search coverage looked, so a recorded
 * absence or match can no longer be carried to the new commit.
 * Business rules:
 * - Uses the same containment as the plan's verdicts: a root scope covers everything, a directory scope its subtree,
 *   a file scope that file; a matched path is compared exactly after path normalization.
 * Execution flow:
 * 1. Test every changed path against every scope and matched path.
 * Failure cases:
 * - None: no changed path means no intersection.
 * Side effects:
 * - Pure function.
 */
export function coverageTouchedByPaths(
  coverage: Pick<
    DecisionTechnicalManifest["searchCoverage"][number],
    "scopes" | "matchedPaths"
  >,
  changedPaths: readonly string[],
): boolean {
  return changedPaths.some(
    (path) =>
      coverage.scopes.some((scope) => scopeContains(scope.path, path)) ||
      coverage.matchedPaths.some(
        (match) => normalizePath(match) === normalizePath(path),
      ),
  );
}

/**
 * Business purpose: Collect every changed file of a repository with all paths it touches, so rename sources are not
 * forgotten when a decision cited the old path.
 * Business rules:
 * - A renamed file touches its new path (the classified path) and its old path from the change set.
 * Execution flow:
 * 1. Index renames by new path, then attach the old path to the classified file.
 * Failure cases:
 * - None: a rename missing from the change set keeps only its new path.
 * Side effects:
 * - Pure function.
 */
function touchedFiles(repository: CodeImpactRepositoryInput): TouchedFile[] {
  const oldPathByNewPath = new Map(
    repository.changeSet.renamedFiles.map((rename) => [
      rename.newPath,
      rename.oldPath,
    ]),
  );
  return repository.files.map((file) => {
    const oldPath = oldPathByNewPath.get(file.path);
    return {
      repositoryKey: repository.repositoryKey,
      changeClass: file.changeClass,
      paths: oldPath ? [file.path, oldPath] : [file.path],
    };
  });
}

/**
 * Business purpose: Build one rule verdict with its stable reason list and the repositories that caused it.
 * Business rules:
 * - Only REBIND_REQUIRED asks for evidence rebinding; reasons and repository keys are de-duplicated and the keys sorted.
 * Execution flow:
 * 1. Assemble the contract verdict object.
 * Failure cases:
 * - None: the caller supplies an already-decided verdict.
 * Side effects:
 * - Pure function.
 */
function verdict(
  assessmentRuleId: string,
  value: RuleCodeVerdict["verdict"],
  reasons: CodeImpactReason[],
  repositoryKeys: Iterable<string>,
): RuleCodeVerdict {
  return {
    assessmentRuleId,
    verdict: value,
    reasons: [...new Set(reasons)],
    rebindRequired: value === CODE_RULE_VERDICTS.REBIND_REQUIRED,
    repositoryKeys: [...new Set(repositoryKeys)].sort(compareText),
  };
}

/**
 * Business purpose: Order identifiers identically on every host so verdict lists and digests are reproducible.
 * Business rules:
 * - Code-unit order, never locale order.
 * Execution flow:
 * 1. Compare two strings.
 * Failure cases:
 * - None: any two strings are comparable.
 * Side effects:
 * - Pure function.
 */
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Business purpose: Decide, for one rule, whether a code change between the base and the target commits can have
 * changed the rule's earlier decision, so reuse is offered only when a missed impact is impossible by construction.
 * Business rules:
 * - The checks below run in this order and the first that applies decides.
 * - A rule without a base decision manifest, or with an incomplete one, is UNKNOWN (CODE_IMPACT_UNKNOWN).
 * 1. Any repository whose change set is incomplete makes the rule UNKNOWN (CODE_CHANGE_SET_INCOMPLETE).
 * 2. Any infrastructure, configuration or dependency change anywhere makes the rule IMPACTED with the matching reasons.
 * 3. A deleted file that the decision cited makes the rule IMPACTED (CODE_EVIDENCE_DELETED).
 * 4. A behavioural (SOURCE) or unclassifiable (UNKNOWN) change in any repository: without a concluded graph (none, or
 *    still PENDING) the rule is IMPACTED (CODE_IMPACT_UNSCOPED); with an unresolved graph it is UNKNOWN; with a resolved graph it is IMPACTED
 *    (CODE_GRAPH_AFFECTED) when an affected file (or the changed file itself) meets the rule's evidence, matched paths or
 *    coverage scopes, otherwise the next steps decide.
 * 5. A docs/tests/assets change on a cited path is IMPACTED (CODE_EVIDENCE_TOUCHED); inside a coverage scope or on a
 *    matched path it is IMPACTED (CODE_COVERAGE_SCOPE_CHANGED).
 * 6. A cosmetic or identical-rename change inside coverage is IMPACTED (CODE_COVERAGE_SCOPE_CHANGED), because the
 *    searched text changed; otherwise on a cited path it is REBIND_REQUIRED (CODE_COSMETIC_ONLY).
 * 7. Anything else is CLEAN.
 * Execution flow:
 * 1. Apply the manifest guard, then steps 1–7 against the classified files of every repository.
 * Failure cases:
 * - None: missing knowledge always yields UNKNOWN or IMPACTED, never CLEAN.
 * Side effects:
 * - Pure function.
 */
function classifyRule(
  assessmentRuleId: string,
  manifest: DecisionTechnicalManifest | undefined,
  repositories: readonly CodeImpactRepositoryInput[],
  files: readonly TouchedFile[],
): RuleCodeVerdict {
  const allKeys = repositories.map((repository) => repository.repositoryKey);
  if (!manifest || manifest.manifestIncomplete) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.UNKNOWN,
      [CODE_IMPACT_REASONS.CODE_IMPACT_UNKNOWN],
      allKeys,
    );
  }
  // 1. An incomplete change set cannot prove that nothing else changed.
  const incomplete = repositories.filter(
    (repository) => !repository.changeSet.complete,
  );
  if (incomplete.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.UNKNOWN,
      [CODE_IMPACT_REASONS.CODE_CHANGE_SET_INCOMPLETE],
      incomplete.map((repository) => repository.repositoryKey),
    );
  }
  // 2. Infrastructure, configuration and dependencies can change any rule's behaviour.
  const broad = BROAD_CLASS_REASONS.flatMap(([changeClass, reason]) => {
    const hits = files.filter((file) => file.changeClass === changeClass);
    return hits.length ? [{ reason, hits }] : [];
  });
  if (broad.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.IMPACTED,
      broad.map(({ reason }) => reason),
      broad.flatMap(({ hits }) => hits.map((file) => file.repositoryKey)),
    );
  }
  const footprint = footprintOf(manifest);
  // 3. A cited file that no longer exists.
  const deleted = repositories.filter((repository) =>
    repository.changeSet.deletedFiles.some((path) =>
      touchesEvidence(
        {
          repositoryKey: repository.repositoryKey,
          changeClass: CODE_CHANGE_CLASSES.UNKNOWN,
          paths: [path],
        },
        footprint,
      ),
    ),
  );
  if (deleted.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.IMPACTED,
      [CODE_IMPACT_REASONS.CODE_EVIDENCE_DELETED],
      deleted.map((repository) => repository.repositoryKey),
    );
  }
  // 4. Behavioural changes can reach the rule through code paths only a graph can follow.
  const behavioural = files.filter((file) =>
    BEHAVIOURAL_CLASSES.has(file.changeClass),
  );
  if (behavioural.length > 0) {
    const sourceRepositories = repositories.filter((repository) =>
      behavioural.some(
        (file) => file.repositoryKey === repository.repositoryKey,
      ),
    );
    // No graph, or one still being computed: the Stage A policy applies.
    const unscoped = sourceRepositories.filter(
      (repository) => !graphConcluded(repository.graph),
    );
    if (unscoped.length > 0) {
      return verdict(
        assessmentRuleId,
        CODE_RULE_VERDICTS.IMPACTED,
        [CODE_IMPACT_REASONS.CODE_IMPACT_UNSCOPED],
        unscoped.map((repository) => repository.repositoryKey),
      );
    }
    const unresolved = sourceRepositories.filter(
      (repository) =>
        repository.graph?.status !== GRAPH_IMPACT_STATUSES.RESOLVED ||
        repository.graph.unresolvedFiles.length > 0,
    );
    if (unresolved.length > 0) {
      return verdict(
        assessmentRuleId,
        CODE_RULE_VERDICTS.UNKNOWN,
        [CODE_IMPACT_REASONS.CODE_IMPACT_UNKNOWN],
        unresolved.map((repository) => repository.repositoryKey),
      );
    }
    // A changed file is always affected by its own change, whatever the graph reports.
    const affected: TouchedFile[] = [
      ...sourceRepositories.flatMap((repository) =>
        (repository.graph?.affectedFiles ?? []).map((file) => ({
          repositoryKey: file.repositoryKey,
          changeClass: CODE_CHANGE_CLASSES.SOURCE,
          paths: [file.path],
        })),
      ),
      ...behavioural,
    ];
    const reached = affected.filter(
      (file) =>
        touchesEvidence(file, footprint) || touchesCoverage(file, footprint),
    );
    if (reached.length > 0) {
      return verdict(
        assessmentRuleId,
        CODE_RULE_VERDICTS.IMPACTED,
        [CODE_IMPACT_REASONS.CODE_GRAPH_AFFECTED],
        reached.map((file) => file.repositoryKey),
      );
    }
  }
  // 5. Docs, tests and assets cannot change behaviour, but they are evidence or searched text themselves.
  const nonExecutable = files.filter(
    (file) => file.changeClass === CODE_CHANGE_CLASSES.NON_EXECUTABLE,
  );
  const touchedEvidence = nonExecutable.filter((file) =>
    touchesEvidence(file, footprint),
  );
  const touchedScope = nonExecutable.filter((file) =>
    touchesCoverage(file, footprint),
  );
  if (touchedEvidence.length > 0 || touchedScope.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.IMPACTED,
      [
        ...(touchedEvidence.length
          ? [CODE_IMPACT_REASONS.CODE_EVIDENCE_TOUCHED]
          : []),
        ...(touchedScope.length
          ? [CODE_IMPACT_REASONS.CODE_COVERAGE_SCOPE_CHANGED]
          : []),
      ],
      [...touchedEvidence, ...touchedScope].map((file) => file.repositoryKey),
    );
  }
  // 6. Layout-only edits keep behaviour; searched text inside coverage may still differ (D6), cited lines may move.
  const layout = files.filter((file) =>
    LAYOUT_ONLY_CLASSES.has(file.changeClass),
  );
  const layoutInScope = layout.filter((file) =>
    touchesCoverage(file, footprint),
  );
  if (layoutInScope.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.IMPACTED,
      [CODE_IMPACT_REASONS.CODE_COVERAGE_SCOPE_CHANGED],
      layoutInScope.map((file) => file.repositoryKey),
    );
  }
  const layoutOnEvidence = layout.filter((file) =>
    touchesEvidence(file, footprint),
  );
  if (layoutOnEvidence.length > 0) {
    return verdict(
      assessmentRuleId,
      CODE_RULE_VERDICTS.REBIND_REQUIRED,
      [CODE_IMPACT_REASONS.CODE_COSMETIC_ONLY],
      layoutOnEvidence.map((file) => file.repositoryKey),
    );
  }
  // 7. Nothing the decision relied on or searched was changed.
  return verdict(assessmentRuleId, CODE_RULE_VERDICTS.CLEAN, [], []);
}

/**
 * Business purpose: Summarise one repository's classified change for the plan, so the customer and later confirm
 * steps see which change set was used and how its files were classified.
 * Business rules:
 * - The histogram lists only classes that occurred; a missing graph is NOT_REQUESTED and a PENDING one has no digest,
 *   so the plan shows that a narrowed plan will be available later; a concluded graph pins its result digest.
 * Execution flow:
 * 1. Count files per class and copy the change set digest, completeness and graph identity.
 * Failure cases:
 * - None: an empty file list yields an empty histogram.
 * Side effects:
 * - Pure function.
 */
function repositoryBlock(
  repository: CodeImpactRepositoryInput,
): CodeImpactRepositoryBlock {
  const classHistogram: CodeImpactRepositoryBlock["classHistogram"] = {};
  for (const file of repository.files) {
    classHistogram[file.changeClass] =
      (classHistogram[file.changeClass] ?? 0) + 1;
  }
  return {
    repositoryKey: repository.repositoryKey,
    changeSetDigest: repository.changeSet.digest,
    complete: repository.changeSet.complete,
    classHistogram,
    graphImpactStatus:
      repository.graph?.status ?? GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
    graphImpactDigest: repository.graph?.digest ?? null,
  };
}

/**
 * Business purpose: Report newly adopted AI, cryptography or similar libraries so a reviewer sees that a dependency
 * change may widen compliance scope.
 * Business rules:
 * - Advisory only; never changes a verdict. A manifest whose new text could not be read is reported as unparsed rather
 *   than silently ignored.
 * Execution flow:
 * 1. Run the capability detector over every changed manifest and union the sorted signals.
 * Failure cases:
 * - None: unreadable or unparsable manifests yield the unparsed marker.
 * Side effects:
 * - Pure function.
 */
function capabilitySignals(
  repositories: readonly CodeImpactRepositoryInput[],
): string[] {
  const signals = new Set<string>();
  for (const repository of repositories) {
    for (const manifest of repository.dependencyManifests ?? []) {
      const found =
        manifest.newContent === null
          ? [NEW_CAPABILITY_UNPARSED_MANIFEST_SIGNAL]
          : detectNewCapabilitySignals(
              manifest.path,
              manifest.oldContent,
              manifest.newContent,
            );
      for (const signal of found) signals.add(signal);
    }
  }
  return [...signals].sort(compareText);
}

/**
 * Business purpose: Turn the classified code change of every repository of an assessment into one code verdict per
 * selected rule (D3), so the reassessment plan can reuse decisions only where a missed impact is impossible.
 * Business rules:
 * - Every repository of the assessment that changed is considered for every rule (a behavioural change in any
 *   repository impacts every rule while no graph scopes it).
 * - Each selected rule gets exactly one verdict; see classifyRule for the ordered decision table.
 * - Verdicts are sorted by rule id and repositories keep the input order, so equal inputs give equal output.
 * - A dependency graph narrows verdicts only in a single-repository assessment; with more repositories every graph is
 *   ignored (R9), so a behavioural change keeps impacting every rule (CODE_IMPACT_UNSCOPED).
 * Execution flow:
 * 1. Drop the graphs the graph worker cannot vouch for, then collect every touched file of every repository.
 * 2. Classify each selected rule against its manifest.
 * 3. Summarise each repository and collect advisory capability signals.
 * Failure cases:
 * - None: missing manifests or incomplete change sets yield UNKNOWN verdicts.
 * Side effects:
 * - Pure function: no persistence or external actions.
 */
export function analyzeCodeImpact(input: CodeImpactInput): CodeImpactAnalysis {
  const repositories = usableGraphRepositories(input);
  const files = repositories.flatMap(touchedFiles);
  const ruleIds = [...new Set(input.selectedRuleIds)].sort(compareText);
  return {
    verdicts: ruleIds.map((ruleId) =>
      classifyRule(ruleId, input.manifests.get(ruleId), repositories, files),
    ),
    repositories: repositories.map(repositoryBlock),
    newCapabilitySignals: capabilitySignals(repositories),
  };
}

/**
 * Business purpose: Keep a dependency graph from narrowing a verdict when it cannot see the whole assessment, so a rule
 * is never carried over only because the graph of one repository misses code of another repository that depends on it
 * (Ruling R9).
 * Business rules:
 * - The graph worker analyses one repository per command and cannot follow call edges across repositories, so graphs are
 *   used only when the assessment has exactly one repository.
 * - The assessment's repository count includes unchanged repositories; the input list only holds changed ones, so the
 *   larger of the declared count and the listed repositories decides, and a missing count never hides a second
 *   repository that is listed.
 * - Ignored graphs are reported as NOT_REQUESTED, so the plan never pins a graph digest that did not decide anything.
 * Execution flow:
 * 1. Compare the assessment repository count with one.
 * 2. Return the repositories unchanged for a single-repository assessment, otherwise the same repositories without graphs.
 * Failure cases:
 * - None: ignoring a graph only makes the Stage A policy (every rule IMPACTED) apply to behavioural changes.
 * Side effects:
 * - Pure function.
 */
function usableGraphRepositories(
  input: CodeImpactInput,
): readonly CodeImpactRepositoryInput[] {
  const repositoryCount = Math.max(
    input.assessmentRepositoryCount ?? 0,
    input.repositories.length,
  );
  return repositoryCount > 1
    ? input.repositories.map((repository) => ({ ...repository, graph: null }))
    : input.repositories;
}

/**
 * Business purpose: Produce the code-impact block pinned in a reassessment plan, so the plan digest changes whenever a
 * change set, a classification, a verdict, the policy or the rollout mode changes.
 * Business rules:
 * - The impact digest covers the policy revision, reuse mode, repository summaries, verdicts and capability signals.
 * Execution flow:
 * 1. Assemble the block and hash its content together with the verdicts.
 * Failure cases:
 * - None: the analysis is already complete.
 * Side effects:
 * - Pure function.
 */
export function buildCodeImpactBlock(
  analysis: CodeImpactAnalysis,
  reuseMode: CodeReuseMode,
): CodeImpact {
  const content = {
    policyRevision: CODE_IMPACT_POLICY_REVISION,
    reuseMode,
    repositories: analysis.repositories,
    newCapabilitySignals: analysis.newCapabilitySignals,
  };
  return {
    ...content,
    impactDigest: `sha256:${sha256Hex(
      canonicalJson({ ...content, verdicts: analysis.verdicts }),
    )}`,
  };
}
