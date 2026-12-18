import { ASSESSMENT_EVIDENCE_TYPES } from "@lcsp/contracts/assessment-domain";
import { deterministicUuid } from "../../../domain/domain-ids.js";

/** The stored form of one cited source excerpt: what is persisted and what identifies it. */
export interface SourceEvidenceRecord {
  contentSha256: string;
  payload: { path: string; startLine: number; endLine: number };
  identity: string;
}

/**
 * Business purpose: Give a cited source excerpt one stored form and one identity, whether the Root cites it or a
 * reassessment carries an earlier citation to a newer commit, so both produce the same evidence row.
 * Business rules:
 * - The content digest of source evidence is the excerpt hash the agent recorded; the payload keeps only the path and
 *   the 1-based inclusive line range.
 * - The identity covers the evidence type, path, line range and excerpt hash, so a moved excerpt is a different
 *   evidence than the same excerpt at its old position.
 * Execution flow:
 * 1. Use the excerpt hash as content digest, build the payload and join the identity fields.
 * Failure cases:
 * - None: the caller has already validated path scope and line range.
 * Side effects:
 * - Pure function.
 */
export function sourceEvidenceRecord(input: {
  path: string;
  startLine: number;
  endLine: number;
  excerptSha256: string;
}): SourceEvidenceRecord {
  return {
    contentSha256: input.excerptSha256,
    payload: {
      path: input.path,
      startLine: input.startLine,
      endLine: input.endLine,
    },
    identity: `${ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE}|${input.path}|${input.startLine}|${input.endLine}|${input.excerptSha256}`,
  };
}

/**
 * Business purpose: Derive the stable evidence id of an accepted evidence within one assessment and repository pin,
 * so a replayed acceptance finds the row it created instead of duplicating it.
 * Business rules:
 * - One-repository assessments keep the original identity (assessment, commit, evidence identity) so replays of
 *   existing evidence stay idempotent; with several repositories the key also includes the repository key, which keeps
 *   equal excerpts of different repositories apart.
 * Execution flow:
 * 1. Choose the identity form by the number of pinned repositories and hash it to a UUID.
 * Failure cases:
 * - None: any input yields an id.
 * Side effects:
 * - Pure function.
 */
export function assessmentEvidenceId(input: {
  assessmentId: string;
  repositoryKey: string;
  repositoryCommit: string;
  identity: string;
  repositoryCount: number;
}): string {
  return deterministicUuid(
    input.repositoryCount > 1
      ? `${input.assessmentId}|${input.repositoryKey}|${input.repositoryCommit}|${input.identity}`
      : `${input.assessmentId}|${input.repositoryCommit}|${input.identity}`,
  );
}
