import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import {
  ASSESSMENT_DECISION_RECORD_STATES,
  CHANGE_SET_INCOMPLETE_REASONS,
  CODE_CHANGE_CLASSES,
  CODE_REUSE_MODES,
  repositoryChangeSetSchema,
  type CodeImpact,
  type CodeReuseMode,
  type ReassessmentPlanPayload,
  type RepositoryChangeSet,
  type RuleCodeVerdict,
} from "@lcsp/contracts/assessment-domain";
import { REPOSITORY_CONNECTION_STATUSES } from "@lcsp/contracts/github-integration";

import type { AppConfig } from "../../../../config/config.types.js";
import {
  REPOSITORY_CONNECTION_REPOSITORY,
  type RepositoryConnectionRepository,
} from "../../../github-integration/application/ports/persistence/repository-connection.repository.js";
import { RepositoryChangeDetectorService } from "../../../github-integration/application/services/repository-change-detector.service.js";
import {
  RepositoryRevisionResolver,
  RevisionResolutionFailure,
} from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import { buildIncompleteChangeSet } from "../../../github-integration/domain/repository-change-set.js";
import { currentEvidenceRevalidationMaxFileBytes } from "../../config/evidence-revalidation.config.js";
import {
  classifyChangedFile,
  supportsCosmeticComparison,
} from "../../domain/change-classifier.js";
import {
  analyzeCodeImpact,
  buildCodeImpactBlock,
  CODE_IMPACT_EXPANDER,
  graphConcluded,
  type CodeImpactExpander,
  type CodeImpactRepositoryInput,
  type DependencyManifestContent,
  type GraphImpactResult,
} from "../../domain/code-impact.js";
import {
  CHANGE_CLASSIFICATION_REASONS,
  CLASSIFIABLE_FILE_STATUSES,
  type ClassifiableFile,
  type ClassifiedFile,
} from "../../types/change-classifier.types.js";
import { DecisionTechnicalManifestLoader } from "./decision-technical-manifest.loader.js";
import { reassessmentCodeProjectionChanged } from "./reassessment-legal-problems.js";

/** Used when the application configuration is not available (unit tests, scripts). */
const DEFAULT_CODE_IMPACT_MAX_CONTENT_FILES = 40;

/** One repository of the base assessment whose target commit differs from its pinned commit. */
export interface CodeImpactRepositoryRequest {
  repositoryKey: string;
  connectionId: string;
  repositoryFullName: string;
  sourcePathPrefix: string | null;
  previousCommit: string;
  targetCommit: string;
}

/** Provider-side result of a plan's code analysis, gathered outside any database transaction. */
export interface CollectedCodeChanges {
  repositories: CodeImpactRepositoryInput[];
  /** Repositories of the whole base assessment, changed or not; more than one disables graph narrowing (R9). */
  assessmentRepositoryCount: number;
}

export interface CodeImpactResult {
  codeImpact: CodeImpact;
  /** By assessmentRuleId. */
  verdicts: Map<string, RuleCodeVerdict>;
}

/** A file whose text must be read, and which commit/path pairs prove it. */
interface ContentRequest {
  file: ClassifiableFile;
  oldRead: { commit: string; path: string } | null;
  newRead: { commit: string; path: string };
}

interface DetectedRepository {
  request: CodeImpactRepositoryRequest;
  changeSet: RepositoryChangeSet;
  graph: GraphImpactResult | null;
  files: Array<{ file: ClassifiableFile; preliminary: ClassifiedFile }>;
}

const PACKAGE_MANIFEST = "package.json";

/**
 * Business purpose: Build the identity of one file version read from the provider.
 * Business rules:
 * - A commit and a path identify one immutable text.
 * Execution flow:
 * 1. Join commit and path with a separator that cannot occur in either.
 * Failure cases:
 * - None: any commit and path form a key.
 * Side effects:
 * - Pure function.
 */
function contentKey(read: { commit: string; path: string }): string {
  return `${read.commit}\u0000${read.path}`;
}

/**
 * Business purpose: Tell whether a path is an npm package manifest, the only dependency manifest whose added packages
 * can be listed for capability signals.
 * Business rules:
 * - Matched by basename, case-insensitively.
 * Execution flow:
 * 1. Compare the lower-cased basename.
 * Failure cases:
 * - None: a path without a basename is not a manifest.
 * Side effects:
 * - Pure function.
 */
function isPackageManifest(path: string): boolean {
  return (
    (path.replaceAll("\\", "/").split("/").pop() ?? "").toLowerCase() ===
    PACKAGE_MANIFEST
  );
}

/**
 * Business purpose: Translate a stored change set into the per-file statuses the classifier understands, without
 * reading any file.
 * Business rules:
 * - Added/copied files are ADDED, deleted files REMOVED, modified files MODIFIED.
 * - A type change (for example file to symlink) has no comparable text, so it is MODIFIED without a patch (UNKNOWN).
 * - A rename carries its old path; the provider's identical flag stands in for byte equality, and an edited rename
 *   has no content here (UNKNOWN, treated like a behavioural change).
 * - A file listed as unpatched (binary or too large) has no patch.
 * Execution flow:
 * 1. Map every change-set list to classifiable files and sort them by path.
 * Failure cases:
 * - None: an empty change set yields no files.
 * Side effects:
 * - Pure function.
 */
export function classifiableFiles(
  changeSet: RepositoryChangeSet,
): ClassifiableFile[] {
  const unpatched = new Set(changeSet.unpatchedFiles);
  return [
    ...changeSet.addedFiles.map((path) => ({
      path,
      status: CLASSIFIABLE_FILE_STATUSES.ADDED,
      patchAvailable: !unpatched.has(path),
    })),
    ...changeSet.modifiedFiles.map((path) => ({
      path,
      status: CLASSIFIABLE_FILE_STATUSES.MODIFIED,
      patchAvailable: !unpatched.has(path),
    })),
    ...changeSet.deletedFiles.map((path) => ({
      path,
      status: CLASSIFIABLE_FILE_STATUSES.REMOVED,
      patchAvailable: !unpatched.has(path),
    })),
    ...changeSet.typeChangedFiles.map((path) => ({
      path,
      status: CLASSIFIABLE_FILE_STATUSES.MODIFIED,
      patchAvailable: false,
    })),
    ...changeSet.renamedFiles.map((rename) => ({
      path: rename.newPath,
      oldPath: rename.oldPath,
      status: CLASSIFIABLE_FILE_STATUSES.RENAMED,
      patchAvailable: !unpatched.has(rename.newPath),
      ...(rename.identical ? { oldContent: "", newContent: "" } : {}),
    })),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Business purpose: Return both versions of a requested file only when every version it needs was actually read.
 * Business rules:
 * - An added file needs only its new text (old text is null); any other file needs both texts.
 * Execution flow:
 * 1. Look up the new and, when required, the old text.
 * Failure cases:
 * - A file that was not requested, or a version that could not be read, yields null.
 * Side effects:
 * - Pure function.
 */
function readTexts(
  entry: ContentRequest | undefined,
  contents: ReadonlyMap<string, string>,
): { oldContent: string | null; newContent: string } | null {
  if (!entry) return null;
  const newContent = contents.get(contentKey(entry.newRead));
  const oldContent = entry.oldRead
    ? contents.get(contentKey(entry.oldRead))
    : null;
  return newContent === undefined || oldContent === undefined
    ? null
    : { oldContent, newContent };
}

/**
 * Business purpose: Tell whether reading a file's two versions could still change its class to COSMETIC.
 * Business rules:
 * - Only a patched modification of a TS/JS/JSON file whose path carries no stronger class qualifies.
 * Execution flow:
 * 1. Check the preliminary UNKNOWN/CONTENT_UNAVAILABLE result, the status, the patch and the language.
 * Failure cases:
 * - None: any other file needs no content.
 * Side effects:
 * - Pure function.
 */
function awaitsContent(
  file: ClassifiableFile,
  preliminary: ClassifiedFile,
): boolean {
  return (
    preliminary.changeClass === CODE_CHANGE_CLASSES.UNKNOWN &&
    preliminary.reasons.includes(
      CHANGE_CLASSIFICATION_REASONS.CONTENT_UNAVAILABLE,
    ) &&
    file.status === CLASSIFIABLE_FILE_STATUSES.MODIFIED &&
    file.patchAvailable &&
    supportsCosmeticComparison(file.path)
  );
}

/**
 * Business purpose: Avoid provider reads that cannot change any rule's verdict.
 * Business rules:
 * - Every rule is already decided when a change set is incomplete, when infrastructure, configuration or dependencies
 *   changed, or when a behavioural/unprovable change sits in a repository without a concluded dependency graph (none,
 *   or still PENDING) (D3 steps 1, 2 and 4); a cosmetic proof could then not make any rule cleaner.
 * Execution flow:
 * 1. Inspect completeness, broad classes and graph-less behavioural files of every repository.
 * Failure cases:
 * - None: an empty repository list decides nothing.
 * Side effects:
 * - Pure function.
 */
function decidedWithoutContent(
  repositories: readonly DetectedRepository[],
): boolean {
  return repositories.some(
    (repository) =>
      !repository.changeSet.complete ||
      repository.files.some(({ file, preliminary }) => {
        const changeClass = preliminary.changeClass;
        if (
          changeClass === CODE_CHANGE_CLASSES.INFRASTRUCTURE ||
          changeClass === CODE_CHANGE_CLASSES.CONFIGURATION ||
          changeClass === CODE_CHANGE_CLASSES.DEPENDENCY
        ) {
          return true;
        }
        const behavioural =
          changeClass === CODE_CHANGE_CLASSES.SOURCE ||
          (changeClass === CODE_CHANGE_CLASSES.UNKNOWN &&
            !awaitsContent(file, preliminary));
        return behavioural && !graphConcluded(repository.graph);
      }),
  );
}

/**
 * Business purpose: Ask the graph worker only for the repositories whose analysis can change a verdict, so no worker
 * run (and no customer source download) is spent on changes that already impact every rule.
 * Business rules:
 * - Nothing is requested in an assessment with more than one repository: the graph worker analyses one repository per
 *   command and cannot see calls across repositories, so its result could never narrow a verdict (R9).
 * - Nothing is requested when any repository's change set is incomplete (every rule is UNKNOWN) or when an
 *   infrastructure, configuration or dependency change anywhere impacts every rule (D3 steps 1 and 2).
 * - Otherwise a repository is a candidate when its change set is complete and it changed a behavioural (SOURCE) or not
 *   yet provable (UNKNOWN) file; docs/tests/assets, cosmetic and identical-rename changes need no graph.
 * Execution flow:
 * 1. Reject the whole plan for a multi-repository assessment, incomplete or broad changes, then keep the behavioural
 *    repositories.
 * Failure cases:
 * - None: an empty list means no graph is requested.
 * Side effects:
 * - Pure function.
 */
function graphCandidates<
  T extends {
    changeSet: RepositoryChangeSet;
    files: ReadonlyArray<{ preliminary: ClassifiedFile }>;
  },
>(repositories: readonly T[], assessmentRepositoryCount: number): T[] {
  if (assessmentRepositoryCount > 1) return [];
  if (
    repositories.some(
      (repository) =>
        !repository.changeSet.complete ||
        repository.files.some(
          ({ preliminary }) =>
            preliminary.changeClass === CODE_CHANGE_CLASSES.INFRASTRUCTURE ||
            preliminary.changeClass === CODE_CHANGE_CLASSES.CONFIGURATION ||
            preliminary.changeClass === CODE_CHANGE_CLASSES.DEPENDENCY,
        ),
    )
  ) {
    return [];
  }
  return repositories.filter((repository) =>
    repository.files.some(
      ({ preliminary }) =>
        preliminary.changeClass === CODE_CHANGE_CLASSES.SOURCE ||
        preliminary.changeClass === CODE_CHANGE_CLASSES.UNKNOWN,
    ),
  );
}

/**
 * Business purpose: Before a reassessment is created, prove that the code change sets its plan relied on are exactly
 * the stored, immutable comparisons, without asking the provider again (D5).
 * Business rules:
 * - Only complete change sets are re-read: incomplete ones may never have been stored (failed attempts) and already
 *   make every rule UNKNOWN, so execution is conservative anyway.
 * - A stored row must exist under the pinned digest, be complete, parse as a change set and match the plan's
 *   repository key and commit pair.
 * - A plan without code impact needs no check.
 * Execution flow:
 * 1. For each pinned complete repository read the stored row by digest.
 * 2. Compare digest, completeness, repository and commits with the plan.
 * Failure cases:
 * - REASSESSMENT_CODE_PROJECTION_CHANGED (409) for a missing or mismatching row.
 * Side effects:
 * - Read-only queries of RepositoryChangeSet.
 */
export async function assertPinnedCodeChangeSets(
  db: Pick<Prisma.TransactionClient, "repositoryChangeSet">,
  input: { payload: ReassessmentPlanPayload; correlationId: string },
): Promise<void> {
  if (!(await readPinnedCodeChangeSets(db, input.payload)).intact) {
    throw reassessmentCodeProjectionChanged(input.correlationId);
  }
}

/**
 * Business purpose: Re-read the exact stored change sets a plan's code verdicts were computed from (D5), so execution
 * relies on the same comparison the customer confirmed and never asks the provider again.
 * Business rules:
 * - Only complete pinned change sets are read; incomplete ones prove nothing and are left out.
 * - A stored row must exist under the pinned digest, be complete, parse as a change set and match the plan's
 *   repository key and commit pair; any other row is reported as not intact and left out.
 * - A plan without code impact has nothing to read and is intact.
 * Execution flow:
 * 1. For each pinned complete repository read the stored row by digest.
 * 2. Keep the rows that match the plan, and flag the result when one does not.
 * Failure cases:
 * - Never throws for data problems: `intact: false` lets the caller reject (confirm) or fall back to Root (seed).
 * Side effects:
 * - Read-only queries of RepositoryChangeSet.
 */
export async function readPinnedCodeChangeSets(
  db: Pick<Prisma.TransactionClient, "repositoryChangeSet">,
  payload: ReassessmentPlanPayload,
): Promise<{ intact: boolean; changeSets: Map<string, RepositoryChangeSet> }> {
  const changeSets = new Map<string, RepositoryChangeSet>();
  let intact = true;
  const codeImpact = payload.codeImpact;
  if (!codeImpact) return { intact, changeSets };
  const repositories = new Map(
    payload.repositories.map((repository) => [
      repository.repositoryKey,
      repository,
    ]),
  );
  for (const pinned of codeImpact.repositories) {
    if (!pinned.complete) continue;
    const row = await db.repositoryChangeSet.findUnique({
      where: { digest: pinned.changeSetDigest },
      select: { digest: true, complete: true, payload: true },
    });
    const stored = row
      ? repositoryChangeSetSchema.safeParse(row.payload)
      : null;
    const repository = repositories.get(pinned.repositoryKey);
    if (
      !row?.complete ||
      !stored?.success ||
      !repository ||
      stored.data.digest !== pinned.changeSetDigest ||
      !stored.data.complete ||
      stored.data.repositoryKey !== pinned.repositoryKey ||
      stored.data.baseCommit !== repository.previousCommit.toLowerCase() ||
      stored.data.targetCommit !== repository.targetCommit.toLowerCase()
    ) {
      intact = false;
      continue;
    }
    changeSets.set(pinned.repositoryKey, stored.data);
  }
  return { intact, changeSets };
}

/**
 * Computes the per-rule code verdicts of a reassessment plan: it detects what changed in each repository, classifies
 * each file (reading text only where a cosmetic proof is possible) and compares the result with the technical
 * footprint of the base decisions.
 */
@Injectable()
export class ReassessmentCodeImpactService {
  private readonly logger = new Logger(ReassessmentCodeImpactService.name);

  constructor(
    private readonly detector: RepositoryChangeDetectorService,
    private readonly revisions: RepositoryRevisionResolver,
    @Inject(REPOSITORY_CONNECTION_REPOSITORY)
    private readonly connections: RepositoryConnectionRepository,
    private readonly manifests: DecisionTechnicalManifestLoader,
    @Inject(CODE_IMPACT_EXPANDER)
    private readonly expander: CodeImpactExpander,
    @Optional() private readonly config?: ConfigService<AppConfig>,
  ) {}

  /**
   * Business purpose: Tell the plan which code-reuse rollout stage applies (D8).
   * Business rules:
   * - Configuration decides; without configuration the safe default SHADOW applies.
   * Execution flow:
   * 1. Read the reassessment configuration and return its mode.
   * Failure cases:
   * - None: a missing configuration falls back to SHADOW.
   * Side effects:
   * - Reads configuration only.
   */
  reuseMode(): CodeReuseMode {
    return (
      this.config?.get("reassessment", { infer: true })?.codeReuseMode ??
      CODE_REUSE_MODES.SHADOW
    );
  }

  /**
   * Business purpose: Gather, for every changed repository of a reassessment, the exact change set and a classification
   * of every changed file, so the plan can tell which decisions a code change can no longer support.
   * Business rules:
   * - The change set is the stored, immutable comparison of the pinned commit and the target commit; a categorised
   *   provider failure becomes an incomplete change set (every rule UNKNOWN), never "nothing changed".
   * - File text is read only for patched modifications of TS/JS/JSON files (to prove a formatting-only edit) and for
   *   package manifests (advisory capability signals), through the owner's ACTIVE connection with one credential lease
   *   per repository, up to the configured number of files per plan; files beyond the cap, unreadable or oversized
   *   files stay UNKNOWN.
   * - No text is read for cosmetic proofs when other changes already decide every rule.
   * - A dependency graph is asked for only where it can narrow a verdict: a repository with a complete change set and
   *   a behavioural (or not yet provable) file, only when the assessment has a single repository (the graph worker
   *   cannot see calls across repositories, R9), and only when no repository is incomplete and no infrastructure,
   *   configuration or dependency change already impacts every rule. A graph that is still PENDING keeps the
   *   conservative policy for this preview; the request is enqueued so a later preview gets the narrowed plan.
   * Execution flow:
   * 1. Detect the change set of each repository (sequentially, one provider call path at a time).
   * 2. Ask the expander for the dependency graph of each graph candidate (cached result, or PENDING after enqueueing).
   * 3. Classify every file by path and status, then choose the files whose text is needed, up to the cap.
   * 4. Read the chosen texts and classify those files again with their content.
   * Failure cases:
   * - RevisionResolutionFailure degrades to an incomplete change set; read failures leave files UNKNOWN; other errors
   *   propagate.
   * Side effects:
   * - Provider calls (compare and file reads), may persist RepositoryChangeSet rows through the detector, may mark a
   *   credential invalid through the lease helper, and (through the expander) may insert one CodeImpactAnalysis row
   *   and one outbox command per graph candidate.
   */
  async collect(input: {
    ownerId: string;
    /** The base assessment being reassessed; graph requests are attributed to it. */
    baseAssessmentId: string;
    correlationId: string;
    /** Repositories of the whole base assessment, changed or not (the request list holds only the changed ones). */
    assessmentRepositoryCount: number;
    repositories: readonly CodeImpactRepositoryRequest[];
  }): Promise<CollectedCodeChanges> {
    const assessmentRepositoryCount = Math.max(
      input.assessmentRepositoryCount,
      input.repositories.length,
    );
    const detected: Array<Omit<DetectedRepository, "graph">> = [];
    for (const request of input.repositories) {
      const changeSet = await this.detect(input, request);
      detected.push({
        request,
        changeSet,
        files: classifiableFiles(changeSet).map((file) => ({
          file,
          preliminary: classifyChangedFile(file),
        })),
      });
    }
    const graphs = await this.expander.expand({
      ownerId: input.ownerId,
      assessmentId: input.baseAssessmentId,
      correlationId: input.correlationId,
      repositories: graphCandidates(detected, assessmentRepositoryCount).map(
        ({ request, changeSet }) => ({
          repositoryKey: changeSet.repositoryKey,
          baseCommit: changeSet.baseCommit,
          targetCommit: changeSet.targetCommit,
          changeSet,
          connectionId: request.connectionId,
          repositoryFullName: request.repositoryFullName,
          sourcePathPrefix: request.sourcePathPrefix,
        }),
      ),
    });
    const repositories: DetectedRepository[] = detected.map((entry) => ({
      ...entry,
      graph: graphs.get(entry.request.repositoryKey) ?? null,
    }));

    const proveCosmetic = !decidedWithoutContent(repositories);
    let budget =
      this.config?.get("reassessment", { infer: true })
        ?.codeImpactMaxContentFiles ?? DEFAULT_CODE_IMPACT_MAX_CONTENT_FILES;
    const result: CodeImpactRepositoryInput[] = [];
    for (const repository of repositories) {
      const requests: ContentRequest[] = [];
      for (const { file, preliminary } of repository.files) {
        const wanted =
          (proveCosmetic && awaitsContent(file, preliminary)) ||
          (preliminary.changeClass === CODE_CHANGE_CLASSES.DEPENDENCY &&
            file.status !== CLASSIFIABLE_FILE_STATUSES.REMOVED &&
            isPackageManifest(file.path));
        if (!wanted || budget <= 0) continue;
        budget -= 1;
        requests.push({
          file,
          newRead: {
            commit: repository.changeSet.targetCommit,
            path: file.path,
          },
          oldRead:
            file.status === CLASSIFIABLE_FILE_STATUSES.ADDED
              ? null
              : {
                  commit: repository.changeSet.baseCommit,
                  path: file.oldPath ?? file.path,
                },
        });
      }
      const contents = await this.readContents(
        input,
        repository.request,
        requests,
      );
      result.push(this.finish(repository, requests, contents));
    }
    return { repositories: result, assessmentRepositoryCount };
  }

  /**
   * Business purpose: Turn the gathered code change into one verdict per rule and the code-impact block the plan pins.
   * Business rules:
   * - Only the base assessment's current ACCEPTED decisions of the owner, under the base Rule Set, have a footprint;
   *   rules without one are UNKNOWN.
   * - The block records the rollout mode, so a plan previewed in SHADOW cannot be confirmed as ENFORCED.
   * Execution flow:
   * 1. Read the base's current accepted decisions and derive their technical manifests.
   * 2. Analyse the selected rules and build the digest-bound block.
   * Failure cases:
   * - None beyond database errors; missing footprints yield UNKNOWN verdicts.
   * Side effects:
   * - Read-only database queries.
   */
  async analyzeInTx(
    tx: Prisma.TransactionClient,
    input: {
      baseAssessmentId: string;
      ownerId: string;
      baseRuleSetVersionId: string;
      ruleIds: readonly string[];
      collected: CollectedCodeChanges;
      reuseMode: CodeReuseMode;
    },
  ): Promise<CodeImpactResult> {
    const coverage = await tx.assessmentDecisionCoverage.findMany({
      where: {
        assessmentId: input.baseAssessmentId,
        ruleSetVersionId: input.baseRuleSetVersionId,
        assessmentCase: { assessment: { ownerId: input.ownerId } },
        currentDecision: { state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED },
      },
      select: { currentDecision: { select: { decisionId: true } } },
    });
    const decisionIds = [
      ...new Set(
        coverage.flatMap((row) =>
          row.currentDecision ? [row.currentDecision.decisionId] : [],
        ),
      ),
    ].sort();
    const manifests = await this.manifests.loadForDecisions(
      tx,
      input.baseAssessmentId,
      decisionIds,
    );
    const analysis = analyzeCodeImpact({
      repositories: input.collected.repositories,
      assessmentRepositoryCount: input.collected.assessmentRepositoryCount,
      manifests,
      selectedRuleIds: [...input.ruleIds],
    });
    return {
      codeImpact: buildCodeImpactBlock(analysis, input.reuseMode),
      verdicts: new Map(
        analysis.verdicts.map((verdict) => [verdict.assessmentRuleId, verdict]),
      ),
    };
  }

  /**
   * Business purpose: Obtain one repository's change set without letting a provider outage look like "no change".
   * Business rules:
   * - A categorised provider/credential failure yields an incomplete PROVIDER_ERROR change set (never stored by this
   *   service), which makes every rule UNKNOWN.
   * Execution flow:
   * 1. Call the detector with the pinned and target commits; convert categorised failures.
   * Failure cases:
   * - Errors other than RevisionResolutionFailure propagate.
   * Side effects:
   * - Provider calls and change-set persistence through the detector.
   */
  private async detect(
    input: { ownerId: string; correlationId: string },
    request: CodeImpactRepositoryRequest,
  ): Promise<RepositoryChangeSet> {
    try {
      return await this.detector.detect({
        ownerId: input.ownerId,
        connectionId: request.connectionId,
        repositoryKey: request.repositoryKey,
        repositoryFullName: request.repositoryFullName,
        baseCommit: request.previousCommit,
        targetCommit: request.targetCommit,
        sourcePathPrefix: request.sourcePathPrefix,
        correlationId: input.correlationId,
      });
    } catch (error: unknown) {
      if (!(error instanceof RevisionResolutionFailure)) throw error;
      this.logger.warn(
        `code change detection failed reason=${error.reasonCode}`,
      );
      return buildIncompleteChangeSet({
        repositoryKey: request.repositoryKey,
        baseCommit: request.previousCommit.toLowerCase(),
        targetCommit: request.targetCommit.toLowerCase(),
        reason: CHANGE_SET_INCOMPLETE_REASONS.PROVIDER_ERROR,
        sourcePathPrefix: request.sourcePathPrefix,
      });
    }
  }

  /**
   * Business purpose: Read the file versions a classification needs through the owner's own connection.
   * Business rules:
   * - Only the owner of an ACTIVE connection to exactly this repository may read; one lease serves the repository.
   * - A failed or oversized read leaves that version absent; a lease failure leaves every version absent.
   * Execution flow:
   * 1. Verify the connection, lease the credential once, read every requested version.
   * Failure cases:
   * - Never throws for provider problems; absent text makes the file UNKNOWN.
   * Side effects:
   * - Read-only provider calls; the lease helper may mark a credential invalid.
   */
  private async readContents(
    input: { ownerId: string; correlationId: string },
    request: CodeImpactRepositoryRequest,
    requests: readonly ContentRequest[],
  ): Promise<Map<string, string>> {
    const contents = new Map<string, string>();
    if (requests.length === 0) return contents;
    const connection = await this.connections.findById(request.connectionId);
    if (
      !connection ||
      connection.status !== REPOSITORY_CONNECTION_STATUSES.active ||
      connection.userId !== input.ownerId ||
      connection.repositoryFullName !== request.repositoryFullName
    ) {
      return contents;
    }
    const maxFileBytes = currentEvidenceRevalidationMaxFileBytes();
    const reads = requests.flatMap((entry) =>
      entry.oldRead ? [entry.oldRead, entry.newRead] : [entry.newRead],
    );
    try {
      await this.revisions.withConnectionLease(
        {
          connection,
          actorId: input.ownerId,
          assessmentId: connection.assessmentId,
          correlationId: input.correlationId,
        },
        async (provider, lease) => {
          if (!provider.readTextFile) return;
          for (const target of reads) {
            try {
              const text: string = await provider.readTextFile(
                lease,
                connection.repositoryFullName,
                target.commit,
                target.path,
              );
              if (Buffer.byteLength(text, "utf8") <= maxFileBytes) {
                contents.set(contentKey(target), text);
              }
            } catch {
              // An unreadable version only means the file cannot be proven cosmetic.
            }
          }
        },
      );
    } catch (error: unknown) {
      // Only the error category is logged: paths and content stay out of the log.
      this.logger.warn(
        `code impact read failed reason=${error instanceof Error ? error.name : "unknown"}`,
      );
    }
    return contents;
  }

  /**
   * Business purpose: Produce the final classification and manifest texts of one repository from what could be read.
   * Business rules:
   * - A file is re-classified with content only when both required versions were read; otherwise the content-free
   *   classification (UNKNOWN for code) stands.
   * - Every changed dependency manifest is reported for capability signals; a manifest without readable text (or any
   *   manifest other than package.json) is reported as unparsed.
   * Execution flow:
   * 1. Re-classify read files, keep the preliminary class for the rest.
   * 2. Collect the dependency manifests with their texts.
   * Failure cases:
   * - None: missing text keeps the content-free classification.
   * Side effects:
   * - Pure assembly.
   */
  private finish(
    repository: DetectedRepository,
    requests: readonly ContentRequest[],
    contents: ReadonlyMap<string, string>,
  ): CodeImpactRepositoryInput {
    const byPath = new Map(requests.map((entry) => [entry.file.path, entry]));
    const files: ClassifiedFile[] = [];
    const dependencyManifests: DependencyManifestContent[] = [];
    for (const { file, preliminary } of repository.files) {
      const text = readTexts(byPath.get(file.path), contents);
      const classified =
        text && awaitsContent(file, preliminary) && text.oldContent !== null
          ? classifyChangedFile({
              ...file,
              oldContent: text.oldContent,
              newContent: text.newContent,
            })
          : preliminary;
      files.push(classified);
      if (
        classified.changeClass === CODE_CHANGE_CLASSES.DEPENDENCY &&
        file.status !== CLASSIFIABLE_FILE_STATUSES.REMOVED
      ) {
        dependencyManifests.push({
          path: file.path,
          oldContent: text?.oldContent ?? null,
          newContent: text?.newContent ?? null,
        });
      }
    }
    return {
      repositoryKey: repository.request.repositoryKey,
      changeSet: repository.changeSet,
      files,
      graph: repository.graph,
      dependencyManifests,
    };
  }
}
