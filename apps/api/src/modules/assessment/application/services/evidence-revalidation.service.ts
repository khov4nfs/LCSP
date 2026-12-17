import { randomUUID } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import {
  DECISION_REUSE_FAILURE_CODES,
  type DecisionReuseFailureCode,
  type DecisionTechnicalManifest,
} from "@lcsp/contracts/assessment-domain";
import {
  REPOSITORY_CONNECTION_STATUSES,
  isRepositoryPathInSourceScope,
} from "@lcsp/contracts/github-integration";

import {
  REPOSITORY_CONNECTION_REPOSITORY,
  type RepositoryConnectionRepository,
} from "../../../github-integration/application/ports/persistence/repository-connection.repository.js";
import { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import { currentEvidenceRevalidationMaxFileBytes } from "../../config/evidence-revalidation.config.js";
import {
  rebindSourceEvidence,
  type RebindResult,
} from "../../domain/evidence-rebinder.js";

export type EvidenceRevalidationInput = {
  ownerId: string;
  connectionId: string;
  repositoryFullName: string;
  targetCommit: string;
  sourcePathPrefix: string | null;
  /** Manifest of one decision, narrowed by the caller to the repository this connection serves. */
  manifest: DecisionTechnicalManifest;
  /** Old path to new path for the files renamed between the pinned and the target commit. */
  renameMap: ReadonlyMap<string, string>;
  /** Overrides the configured per-file size cap. */
  maxFileBytes?: number;
  correlationId?: string;
};

export type EvidenceRevalidationResult =
  | {
      ok: true;
      /** One entry per `manifest.positiveEvidence` item, in the same order; every entry is ok. */
      rebound: RebindResult[];
    }
  | { ok: false; failure: DecisionReuseFailureCode };

const REBIND_FAILED: EvidenceRevalidationResult = {
  ok: false,
  failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
};

/**
 * Proves, against the target commit, that the source code a decision cited is still there, so a decision about code that
 * only moved or was renamed can be reused instead of re-investigated.
 */
@Injectable()
export class EvidenceRevalidationService {
  private readonly logger = new Logger(EvidenceRevalidationService.name);

  constructor(
    private readonly revisions: RepositoryRevisionResolver,
    @Inject(REPOSITORY_CONNECTION_REPOSITORY)
    private readonly connections: RepositoryConnectionRepository,
  ) {}

  /**
   * Business purpose: Re-locate every source excerpt a decision relied on inside the target commit, so the decision can
   * be carried to the new commit only when its code evidence is provably intact.
   * Business rules:
   * - Only the owner of an ACTIVE connection to exactly this repository may read files; any other connection state fails
   *   before a credential is leased.
   * - Rebinding is all-or-nothing: one evidence that cannot be rebound (missing, unreadable or oversized file, changed or
   *   duplicated excerpt, path outside the source scope) fails the whole decision, and the rule is then re-investigated.
   * - REPOSITORY_DOCUMENT evidence (recorded with the 0-0 line sentinel) is not rebound: proving a document unchanged needs
   *   the document extractor. This is a declared limitation, and it fails the decision.
   * - An incomplete manifest (evidence that was unparseable or not accepted) is never rebound.
   * - Files are read at the target commit only, once per distinct resolved path, after applying the rename map.
   * - Failures of the provider or credential are treated as inability to prove, never as success: the cost of a wrong
   *   answer is a missed reuse, not a wrong decision.
   * Execution flow:
   * 1. Fail for an incomplete manifest or any document evidence; succeed immediately when no source was cited.
   * 2. Verify the owner's ACTIVE connection to this repository.
   * 3. Resolve each evidence path through the rename map, reject any path outside the source scope, and lease the
   *    credential once for the whole batch.
   * 4. Read each distinct path at the target commit, rejecting unreadable or oversized files.
   * 5. Rebind each evidence against its file by excerpt hash and return the results in manifest order.
   * Failure cases:
   * - EVIDENCE_REBIND_FAILED for every case above; nothing is thrown for provider, credential or data problems.
   * Side effects:
   * - Read-only provider calls through one leased credential (which may be marked invalid by the lease helper); no
   *   persistence.
   */
  async revalidate(
    input: EvidenceRevalidationInput,
  ): Promise<EvidenceRevalidationResult> {
    const { manifest } = input;
    if (manifest.manifestIncomplete) return REBIND_FAILED;
    if (
      manifest.positiveEvidence.some(
        (item) => item.startLine === 0 && item.endLine === 0,
      )
    ) {
      return REBIND_FAILED;
    }
    if (manifest.positiveEvidence.length === 0) {
      return { ok: true, rebound: [] };
    }

    const connection = await this.connections.findById(input.connectionId);
    if (
      !connection ||
      connection.status !== REPOSITORY_CONNECTION_STATUSES.active ||
      connection.userId !== input.ownerId ||
      connection.repositoryFullName !== input.repositoryFullName
    ) {
      return REBIND_FAILED;
    }

    const maxFileBytes =
      input.maxFileBytes ?? currentEvidenceRevalidationMaxFileBytes();
    const resolvedPaths = manifest.positiveEvidence.map(
      (item) => input.renameMap.get(item.path) ?? item.path,
    );
    // A path outside the pinned source scope is never read: the rebinder would reject it anyway.
    if (
      resolvedPaths.some(
        (path) => !isRepositoryPathInSourceScope(path, input.sourcePathPrefix),
      )
    ) {
      return REBIND_FAILED;
    }
    const distinctPaths = [...new Set(resolvedPaths)];

    let contents: Map<string, string>;
    try {
      contents = await this.revisions.withConnectionLease(
        {
          connection,
          actorId: input.ownerId,
          assessmentId: connection.assessmentId,
          correlationId: input.correlationId ?? randomUUID(),
        },
        async (provider, lease) => {
          const read = provider.readTextFile?.bind(provider);
          if (!read) throw new Error("PROVIDER_CANNOT_READ_FILES");
          const files = new Map<string, string>();
          for (const path of distinctPaths) {
            const content = await read(
              lease,
              connection.repositoryFullName,
              input.targetCommit,
              path,
            );
            if (Buffer.byteLength(content, "utf8") > maxFileBytes) {
              throw new Error("FILE_TOO_LARGE");
            }
            files.set(path, content);
          }
          return files;
        },
      );
    } catch (error: unknown) {
      // Only the error category is logged: paths and content stay out of the log.
      this.logger.warn(
        `evidence rebind read failed reason=${error instanceof Error ? error.name : "unknown"}`,
      );
      return REBIND_FAILED;
    }

    const rebound: RebindResult[] = [];
    for (const [index, item] of manifest.positiveEvidence.entries()) {
      const path = resolvedPaths[index]!;
      const result = rebindSourceEvidence({
        evidence: item,
        targetContent: contents.get(path) ?? "",
        targetPath: path,
        renameMap: input.renameMap,
        sourcePathPrefix: input.sourcePathPrefix,
      });
      if (!result.ok) return REBIND_FAILED;
      rebound.push(result);
    }
    return { ok: true, rebound };
  }
}
