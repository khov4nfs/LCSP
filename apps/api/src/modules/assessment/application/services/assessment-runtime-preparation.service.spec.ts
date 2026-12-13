import { describe, expect, it, jest } from "@jest/globals";
import {
  ArtifactLifecycleState,
  AssessmentAuditMode,
  type Prisma,
} from "@prisma/client";

import { OFFICIAL_LEGAL_CORPUS } from "../../../legal-source/domain/official-legal-authority.js";
import {
  AssessmentRuntimePreparation,
  PIN_RESULTS,
} from "./assessment-runtime-preparation.service.js";

function harness(pinnedId: string | null = null) {
  // An active historical artifact with no admitted original must never supply a new pin.
  const version = {
    id: "legacy",
    legalSourceVersionId: "legacy-source",
    selectedPreparationResults: null as unknown,
  };
  const client = {
    $queryRaw: jest.fn(() => Promise.resolve([{ acquired: true }])),
    complianceRuleSetVersion: {
      findFirst: jest.fn(
        ({ where }: Prisma.ComplianceRuleSetVersionFindFirstArgs) =>
          Promise.resolve(
            where?.lifecycleState === ArtifactLifecycleState.ACTIVE
              ? version
              : null,
          ),
      ),
    },
    legalSourceDocument: {
      findMany: jest
        .fn<
          (args: Prisma.LegalSourceDocumentFindManyArgs) => Promise<
            Array<{
              sourceUrl: string;
              sourceSha256: string;
              blobSha256: string;
            }>
          >
        >()
        .mockResolvedValue([]),
    },
    assessmentCase: {
      create: jest.fn(),
      findUnique: jest.fn(() =>
        Promise.resolve({
          ruleSetVersionId: pinnedId,
          auditMode: AssessmentAuditMode.CUSTOMER_SELECTED,
        }),
      ),
      update: jest.fn(),
    },
    repositorySnapshot: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            id: "snapshot",
            commitSha: "a".repeat(40),
            connectionId: "connection",
            repositoryId: "repository",
            repositoryFullName: "owner/repository",
            sourcePathPrefix: null,
          },
        ]),
      ),
      findFirst: jest.fn(() =>
        Promise.resolve({
          id: "snapshot",
          commitSha: "a".repeat(40),
        }),
      ),
    },
    repositoryScanJob: {
      upsert: jest.fn(() => Promise.resolve({ id: "ticket" })),
    },
    // A case that already carries a legal pin also carries its recorded one-repository set.
    assessmentCaseRepository: {
      findMany: jest.fn(() =>
        Promise.resolve(pinnedId ? [{ repositorySnapshotId: "snapshot" }] : []),
      ),
    },
    assessmentRule: {
      findMany: jest.fn((_args: Prisma.AssessmentRuleFindManyArgs) => {
        void _args;
        return Promise.resolve([
          { assessmentRuleId: "rule", assessmentRuleVersion: 1 },
        ]);
      }),
    },
  };
  return {
    client,
    tx: client as unknown as Prisma.TransactionClient,
    service: new AssessmentRuntimePreparation({} as never, {} as never),
  };
}

describe("New assessment legal admission", () => {
  it("leaves a new case unpinned when historical authority is ineligible", async () => {
    const { service, tx, client } = harness();
    await expect(service.createCaseInTx(tx, "assessment")).resolves.toEqual({
      ruleSetVersionId: null,
    });
    expect(client.assessmentCase.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ruleSetVersionId: null }),
    });
  });

  it("defers a late pin when the active version lacks admitted originals", async () => {
    const { service, tx, client } = harness();
    await expect(
      service.pinRuntimeInputsInTx(tx, {
        assessmentId: "assessment",
        snapshotIds: ["snapshot"],
        correlationId: "cid",
      }),
    ).resolves.toEqual({ result: PIN_RESULTS.WAITING_FOR_COMPLIANCE_RULE_SET });
    expect(client.assessmentCase.update).not.toHaveBeenCalled();
  });

  it("admits an active rule set with an official original", async () => {
    const { service, tx, client } = harness();
    const { downloadUrl, sha256 } = OFFICIAL_LEGAL_CORPUS[0];
    client.legalSourceDocument.findMany.mockResolvedValue([
      { sourceUrl: downloadUrl, sourceSha256: sha256, blobSha256: sha256 },
    ]);
    await expect(service.createCaseInTx(tx, "assessment")).resolves.toEqual({
      ruleSetVersionId: "legacy",
    });
    expect(client.legalSourceDocument.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { legalSourceVersionId: "legacy-source" },
      }),
    );
  });

  it("rejects an active rule set with malformed selectedPreparationResults", async () => {
    const { service, tx, client } = harness();
    const { downloadUrl, sha256 } = OFFICIAL_LEGAL_CORPUS[0];
    client.legalSourceDocument.findMany.mockResolvedValue([
      { sourceUrl: downloadUrl, sourceSha256: sha256, blobSha256: sha256 },
    ]);
    client.complianceRuleSetVersion.findFirst.mockResolvedValue({
      id: "malformed-selected",
      legalSourceVersionId: "legacy-source",
      selectedPreparationResults: [
        { ruleId: "r1", scopeAuthorizationKey: "bad" },
      ],
    });
    await expect(service.createCaseInTx(tx, "assessment")).resolves.toEqual({
      ruleSetVersionId: null,
    });
  });

  it("continues an existing historical pin without re-admitting the corpus", async () => {
    const { service, tx, client } = harness("historic-pin");
    await expect(
      service.pinRuntimeInputsInTx(tx, {
        assessmentId: "assessment",
        snapshotIds: ["snapshot"],
        correlationId: "cid",
      }),
    ).resolves.toEqual({ result: PIN_RESULTS.PINNED });
    expect(client.complianceRuleSetVersion.findFirst).not.toHaveBeenCalled();
    expect(client.legalSourceDocument.findMany).not.toHaveBeenCalled();
    expect(client.assessmentRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ruleSetVersionId: "historic-pin" } }),
    );
  });
});

describe("Reassessment legal admission", () => {
  const fakeTx = () => {
    const create = jest.fn();
    const tx = {
      $queryRaw: jest.fn(() => Promise.resolve([{ acquired: true }])),
      assessmentCase: { create },
    } as unknown as Prisma.TransactionClient;
    return { tx, create };
  };
  const serviceWith = (
    admitInTx: jest.Mock,
    allowHistoricalPinInTx = jest.fn(),
  ) =>
    new AssessmentRuntimePreparation(
      {} as never,
      {} as never,
      {} as never,
      { admitInTx, allowHistoricalPinInTx } as never,
    );

  it("pins a named historical rule set after opting the transaction in", async () => {
    const { tx, create } = fakeTx();
    const allow = jest.fn();
    const admit = jest.fn(() =>
      Promise.resolve({
        admitted: true,
        ruleSetVersionId: "rs-old",
        legalSourceVersionId: "ls-old",
        ruleSetDigest: "d",
        lifecycleState: ArtifactLifecycleState.SUPERSEDED,
        historical: true,
      }),
    );
    const order: string[] = [];
    allow.mockImplementation(() => {
      order.push("allow");
      return Promise.resolve();
    });
    create.mockImplementation(() => {
      order.push("create");
      return Promise.resolve();
    });
    await expect(
      serviceWith(admit, allow).createCaseInTx(tx, "assessment", {
        requestedRuleSetVersionId: "rs-old",
        purpose: "LEGAL_REASSESSMENT",
      }),
    ).resolves.toEqual({ ruleSetVersionId: "rs-old" });
    expect(order).toEqual(["allow", "create"]);
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        ruleSetVersionId: "rs-old",
        auditMode: AssessmentAuditMode.CUSTOMER_SELECTED,
      }),
    });
  });

  it("does not opt in for an ACTIVE rule set", async () => {
    const { tx } = fakeTx();
    const allow = jest.fn();
    const admit = jest.fn((..._args: unknown[]) =>
      Promise.resolve({
        admitted: true,
        ruleSetVersionId: "rs-now",
        legalSourceVersionId: "ls",
        ruleSetDigest: "d",
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        historical: false,
      }),
    );
    await serviceWith(admit, allow).createCaseInTx(tx, "assessment");
    expect(allow).not.toHaveBeenCalled();
    expect(admit).toHaveBeenCalledWith(tx, { purpose: "CURRENT_ASSESSMENT" });
  });

  it("rejects instead of falling back when a named rule set is not admitted", async () => {
    const { tx, create } = fakeTx();
    const admit = jest.fn(() =>
      Promise.resolve({ admitted: false, reason: "NOT_PASSED" }),
    );
    await expect(
      serviceWith(admit).createCaseInTx(tx, "assessment", {
        requestedRuleSetVersionId: "rs-bad",
        purpose: "LEGAL_REASSESSMENT",
        correlationId: "cid-1",
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect(create).not.toHaveBeenCalled();
  });
});
