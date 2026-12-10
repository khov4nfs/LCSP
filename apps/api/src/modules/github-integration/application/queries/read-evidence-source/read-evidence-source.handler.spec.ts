import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_EVIDENCE_TYPES,
} from "@lcsp/contracts/assessment-domain";
import {
  CredentialProvider,
  RepositoryAuthenticationMode,
  RepositoryConnectionStatus,
} from "@prisma/client";
import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import type { RepositoryProviderRegistry } from "../../ports/github-repository-provider.port.js";
import type { CredentialAuthorizationResolverPort } from "../../ports/security/credential-authorization-resolver.port.js";
import { ReadEvidenceSourceHandler } from "./read-evidence-source.handler.js";
import { ReadEvidenceSourceQuery } from "./read-evidence-source.query.js";
import { evidenceSourceLocation, sourceExcerptOf } from "./source-excerpt.js";

const commit = "a".repeat(40);
const file = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n");

describe("sourceExcerptOf", () => {
  it("returns the pointed lines with context and hides credentials", () => {
    const content = [
      "one",
      "two",
      "three",
      'api_key = "sk-ant-abc123"',
      "five",
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBg",
      "-----END PRIVATE KEY-----",
      "nine",
    ].join("\n");
    const excerpt = sourceExcerptOf(content, {
      path: "a.py",
      startLine: 5,
      endLine: 5,
    });
    expect(excerpt?.firstLine).toBe(2);
    expect(excerpt?.highlight).toEqual({ startLine: 5, endLine: 5 });
    expect(excerpt?.lines.join("\n")).not.toContain("sk-ant-abc123");
    expect(excerpt?.lines.slice(-3)).toEqual([
      "[REDACTED]",
      "[REDACTED]",
      "[REDACTED]",
    ]);
  });

  it("finds a file-only match by its search text and refuses binary or stale locations", () => {
    expect(
      sourceExcerptOf(file, { path: "a.py", searchText: "line 7" })?.highlight,
    ).toEqual({ startLine: 7, endLine: 7 });
    expect(
      sourceExcerptOf(file, { path: "a.py", searchText: "absent" })?.highlight,
    ).toBeNull();
    expect(sourceExcerptOf("a\u0000b", { path: "a" })).toBeNull();
    expect(
      sourceExcerptOf(file, { path: "a", startLine: 99, endLine: 99 }),
    ).toBeNull();
  });
});

describe("evidenceSourceLocation", () => {
  const payload = {
    queries: [
      {
        tool: "grep",
        query: "consent",
        resultCount: 1,
        truncated: false,
        matches: [{ path: "src/a.py", startLine: 2, endLine: 3 }],
      },
    ],
  };
  const type = ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE;

  it("reads only a location the evidence recorded", () => {
    expect(
      evidenceSourceLocation(type, payload, { query: 0, match: 0 }),
    ).toEqual({
      path: "src/a.py",
      startLine: 2,
      endLine: 3,
      searchText: "consent",
    });
    expect(
      evidenceSourceLocation(type, payload, { query: 0, match: 1 }),
    ).toBeNull();
    expect(evidenceSourceLocation(type, payload, {})).toBeNull();
    expect(
      evidenceSourceLocation(
        ASSESSMENT_EVIDENCE_TYPES.HUMAN_ANSWER,
        { path: "src/a.py", startLine: 1, endLine: 1 },
        {},
      ),
    ).toBeNull();
  });
});

function fixture(overrides: { prefix?: string | null; evidence?: null } = {}) {
  const evidence = {
    type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
    payload: { path: "src/a.py", startLine: 6, endLine: 7 },
    repositoryKey: null,
    repositoryCommit: commit,
    assessmentCase: { repositorySnapshotId: "snapshot-1", repositories: [] },
  };
  const snapshot = {
    assessmentId: "assessment-1",
    connectionId: "connection-1",
    repositoryId: "repository-1",
    repositoryFullName: "owner/name",
    commitSha: commit,
    sourcePathPrefix: overrides.prefix ?? null,
    connection: {
      userId: "user-1",
      status: RepositoryConnectionStatus.ACTIVE,
      authenticationMode: RepositoryAuthenticationMode.GITHUB_CLI_CREDENTIAL,
      provider: CredentialProvider.GITHUB,
      repositoryId: "repository-1",
      repositoryFullName: "owner/name",
    },
  };
  const findEvidence = jest
    .fn<(args: unknown) => Promise<unknown>>()
    .mockResolvedValue(overrides.evidence === null ? null : evidence);
  const prisma = {
    assessmentEvidence: { findFirst: findEvidence },
    repositorySnapshot: { findUnique: () => Promise.resolve(snapshot) },
  } as unknown as PrismaService;
  const dispose = jest.fn();
  const resolveForConnection = jest
    .fn<(...args: unknown[]) => Promise<unknown>>()
    .mockResolvedValue({ dispose });
  const readTextFile = jest
    .fn<(...args: unknown[]) => Promise<string>>()
    .mockResolvedValue(file);
  const handler = new ReadEvidenceSourceHandler(
    prisma,
    { resolveForConnection } as unknown as CredentialAuthorizationResolverPort,
    {
      get: () => ({ readTextFile }),
    } as unknown as RepositoryProviderRegistry,
  );
  const run = () =>
    handler.execute(
      new ReadEvidenceSourceQuery(
        "assessment-1",
        "evidence-1",
        {},
        "user-1",
        "correlation-1",
      ),
    );
  return { run, findEvidence, resolveForConnection, readTextFile, dispose };
}

describe("ReadEvidenceSourceHandler", () => {
  it("reads the owner's evidence at its pinned commit and releases the credential", async () => {
    const f = fixture();
    await expect(f.run()).resolves.toMatchObject({
      path: "src/a.py",
      repositoryCommit: commit,
      firstLine: 3,
      highlight: { startLine: 6, endLine: 7 },
    });
    expect(f.findEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          evidenceId: "evidence-1",
          assessmentId: "assessment-1",
          assessmentCase: { assessment: { ownerId: "user-1" } },
        },
      }),
    );
    expect(f.readTextFile).toHaveBeenCalledWith(
      expect.anything(),
      "owner/name",
      commit,
      "src/a.py",
    );
    expect(f.dispose).toHaveBeenCalledTimes(1);
  });

  it("masks evidence the caller does not own as not found", async () => {
    const f = fixture({ evidence: null });
    await expect(f.run()).rejects.toMatchObject({
      response: { problem: { status: 404 } },
    });
    expect(f.resolveForConnection).not.toHaveBeenCalled();
  });

  it("never leases a credential for a path outside the pinned source scope", async () => {
    const f = fixture({ prefix: "services" });
    await expect(f.run()).rejects.toMatchObject({
      response: {
        problem: {
          code: ASSESSMENT_DOMAIN_ERROR_CODES.SOURCE_EXCERPT_UNAVAILABLE,
        },
      },
    });
    expect(f.resolveForConnection).not.toHaveBeenCalled();
  });

  it("reports unavailable and still releases the credential when the provider fails", async () => {
    const f = fixture();
    f.readTextFile.mockRejectedValue(new Error("boom"));
    await expect(f.run()).rejects.toMatchObject({
      response: { problem: { status: 422 } },
    });
    expect(f.dispose).toHaveBeenCalledTimes(1);
  });
});
