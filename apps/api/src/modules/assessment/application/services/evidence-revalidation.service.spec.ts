import { describe, expect, it, jest } from "@jest/globals";
import {
  DECISION_REUSE_FAILURE_CODES,
  type DecisionTechnicalManifest,
} from "@lcsp/contracts/assessment-domain";
import {
  CREDENTIAL_PROVIDERS,
  REPOSITORY_AUTHENTICATION_MODES,
  REPOSITORY_CONNECTION_STATUSES,
} from "@lcsp/contracts/github-integration";

import { RevisionResolutionFailure } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import { excerptSha256 } from "../../domain/evidence-rebinder.js";
import { EvidenceRevalidationService } from "./evidence-revalidation.service.js";

const TARGET_COMMIT = "b".repeat(40);

function fileOf(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `statement ${i + 1};`);
}
const SERVICE_LINES = fileOf(60);
SERVICE_LINES[49] = "audit.record()";
SERVICE_LINES[50] = "return result";
const OTHER_LINES = fileOf(30);
OTHER_LINES[9] = "validate(input)";

type PositiveEvidence = DecisionTechnicalManifest["positiveEvidence"][number];

function evidence(
  path: string,
  startLine: number,
  endLine: number,
  lines: string[],
): PositiveEvidence {
  return {
    repositoryKey: "repo-a",
    path,
    startLine,
    endLine,
    excerptSha256: excerptSha256(lines, startLine, endLine),
  };
}

function manifest(
  positiveEvidence: PositiveEvidence[],
  overrides: Partial<DecisionTechnicalManifest> = {},
): DecisionTechnicalManifest {
  return {
    assessmentRuleId: "rule-1",
    decisionId: "decision-1",
    repositoryCommits: { "repo-a": "a".repeat(40) },
    positiveEvidence,
    searchCoverage: [],
    businessFactIds: [],
    manifestIncomplete: false,
    digest: "digest",
    ...overrides,
  };
}

function connection(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-1",
    userId: "owner-1",
    assessmentId: "assessment-1",
    provider: CREDENTIAL_PROVIDERS.github,
    authenticationMode: REPOSITORY_AUTHENTICATION_MODES.githubCliCredential,
    providerCredentialId: "cred-1",
    status: REPOSITORY_CONNECTION_STATUSES.active,
    repositoryFullName: "acme/backend",
    repositoryId: "42",
    ...overrides,
  };
}

function harness(
  options: {
    files?: Record<string, string>;
    connection?: ReturnType<typeof connection> | null;
    withoutReadTextFile?: boolean;
    leaseError?: Error;
  } = {},
) {
  const files = options.files ?? {};
  const readTextFile = jest.fn(
    (_lease: unknown, _repository: string, _commit: string, path: string) => {
      void [_lease, _repository, _commit];
      const content = files[path];
      return content === undefined
        ? Promise.reject(new Error("not found"))
        : Promise.resolve(content);
    },
  );
  const provider = options.withoutReadTextFile ? {} : { readTextFile };
  const lease = { dispose: jest.fn() };
  const withConnectionLease = jest.fn(
    async (
      _input: unknown,
      action: (p: unknown, l: unknown) => Promise<unknown>,
    ) => {
      if (options.leaseError) throw options.leaseError;
      return action(provider, lease);
    },
  );
  const findById = jest.fn(() =>
    Promise.resolve(
      options.connection === undefined ? connection() : options.connection,
    ),
  );
  const service = new EvidenceRevalidationService(
    { withConnectionLease } as never,
    { findById, linkToAssessment: jest.fn() } as never,
  );
  const run = (
    overrides: Partial<
      Parameters<EvidenceRevalidationService["revalidate"]>[0]
    >,
  ) =>
    service.revalidate({
      ownerId: "owner-1",
      connectionId: "conn-1",
      repositoryFullName: "acme/backend",
      targetCommit: TARGET_COMMIT,
      sourcePathPrefix: null,
      manifest: manifest([]),
      renameMap: new Map(),
      ...overrides,
    });
  return { run, readTextFile, withConnectionLease, findById };
}

describe("EvidenceRevalidationService", () => {
  it("rebinds every evidence and reads each distinct path once at the target commit", async () => {
    const f = harness({
      files: {
        "src/service.ts": ["// header", ...SERVICE_LINES].join("\n"),
        "src/other.ts": OTHER_LINES.join("\n"),
      },
    });
    const result = await f.run({
      manifest: manifest([
        evidence("src/other.ts", 10, 10, OTHER_LINES),
        evidence("src/service.ts", 50, 51, SERVICE_LINES),
        evidence("src/service.ts", 5, 6, SERVICE_LINES),
      ]),
    });

    expect(result).toEqual({
      ok: true,
      rebound: [
        {
          ok: true,
          path: "src/other.ts",
          startLine: 10,
          endLine: 10,
          moved: false,
        },
        {
          ok: true,
          path: "src/service.ts",
          startLine: 51,
          endLine: 52,
          moved: true,
        },
        {
          ok: true,
          path: "src/service.ts",
          startLine: 6,
          endLine: 7,
          moved: true,
        },
      ],
    });
    expect(f.readTextFile).toHaveBeenCalledTimes(2);
    expect(f.readTextFile).toHaveBeenCalledWith(
      expect.anything(),
      "acme/backend",
      TARGET_COMMIT,
      "src/service.ts",
    );
    expect(f.withConnectionLease).toHaveBeenCalledTimes(1);
  });

  it("reads a renamed file from its new path", async () => {
    const f = harness({
      files: { "src/invoice-service.ts": SERVICE_LINES.join("\n") },
    });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
      renameMap: new Map([["src/service.ts", "src/invoice-service.ts"]]),
    });
    expect(result).toEqual({
      ok: true,
      rebound: [
        {
          ok: true,
          path: "src/invoice-service.ts",
          startLine: 50,
          endLine: 51,
          moved: false,
        },
      ],
    });
    expect(f.readTextFile).toHaveBeenCalledTimes(1);
    expect(f.readTextFile.mock.calls[0]?.[3]).toBe("src/invoice-service.ts");
  });

  it("succeeds without leasing a credential when the decision cites no source", async () => {
    const f = harness();
    expect(await f.run({ manifest: manifest([]) })).toEqual({
      ok: true,
      rebound: [],
    });
    expect(f.withConnectionLease).not.toHaveBeenCalled();
  });

  it("fails when a file is larger than the size cap", async () => {
    const f = harness({ files: { "src/service.ts": "x".repeat(2_048) } });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
      maxFileBytes: 1_024,
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });

  it("fails when a file is missing at the target commit", async () => {
    const f = harness({ files: {} });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });

  it("fails for repository document evidence without reading anything", async () => {
    const f = harness({ files: { "docs/spec.md": "text" } });
    const result = await f.run({
      manifest: manifest([
        {
          repositoryKey: "repo-a",
          path: "docs/spec.md",
          startLine: 0,
          endLine: 0,
          excerptSha256: "sha256:doc",
        },
      ]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
    expect(f.readTextFile).not.toHaveBeenCalled();
    expect(f.withConnectionLease).not.toHaveBeenCalled();
  });

  it("fails when any single evidence cannot be rebound", async () => {
    const edited = [...SERVICE_LINES];
    edited[49] = "audit.record(ctx)";
    const f = harness({ files: { "src/service.ts": edited.join("\n") } });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });

  it("fails when the rename target leaves the source scope", async () => {
    const f = harness({
      files: { "vendor/service.ts": SERVICE_LINES.join("\n") },
    });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
      renameMap: new Map([["src/service.ts", "vendor/service.ts"]]),
      sourcePathPrefix: "src",
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });

  it("fails for an incomplete manifest without calling the provider", async () => {
    const f = harness({
      files: { "src/service.ts": SERVICE_LINES.join("\n") },
    });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)], {
        manifestIncomplete: true,
      }),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
    expect(f.withConnectionLease).not.toHaveBeenCalled();
  });

  it.each([
    ["another owner", connection({ userId: "someone-else" })],
    ["a revoked connection", connection({ status: "REVOKED" })],
    ["another repository", connection({ repositoryFullName: "acme/other" })],
    ["no connection", null],
  ])("fails before leasing a credential for %s", async (_name, conn) => {
    const f = harness({
      connection: conn,
      files: { "src/service.ts": SERVICE_LINES.join("\n") },
    });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
    expect(f.withConnectionLease).not.toHaveBeenCalled();
  });

  it("fails when the provider cannot read single files", async () => {
    const f = harness({ withoutReadTextFile: true });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });

  it("fails when the credential cannot be leased", async () => {
    const f = harness({
      leaseError: new RevisionResolutionFailure("CREDENTIAL_EXPIRED", 401),
    });
    const result = await f.run({
      manifest: manifest([evidence("src/service.ts", 50, 51, SERVICE_LINES)]),
    });
    expect(result).toEqual({
      ok: false,
      failure: DECISION_REUSE_FAILURE_CODES.EVIDENCE_REBIND_FAILED,
    });
  });
});
