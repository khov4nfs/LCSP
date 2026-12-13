import { describe, expect, it, jest } from "@jest/globals";
import {
  RULE_SET_ADMISSION_PURPOSES,
  RULE_SET_REJECTION_REASONS,
} from "@lcsp/contracts/assessment-domain";
import {
  ArtifactLifecycleState,
  ComplianceRuleSetValidationOutcome,
  type Prisma,
} from "@prisma/client";

import { RuleSetAdmissionService } from "./rule-set-admission.service.js";

type Row = {
  id: string;
  legalSourceVersionId: string;
  selectedPreparationResults: unknown;
  ruleSetDigest: string;
  lifecycleState: ArtifactLifecycleState;
  validationOutcome: ComplianceRuleSetValidationOutcome | null;
  activation: { validationOutcome: ComplianceRuleSetValidationOutcome } | null;
  _count: { rules: number; assessmentRules: number };
};

const PASSED = ComplianceRuleSetValidationOutcome.PASSED;

function row(overrides: Partial<Row> = {}): Row {
  return {
    id: "rs-1",
    legalSourceVersionId: "ls-1",
    selectedPreparationResults: null,
    ruleSetDigest: "digest-1",
    lifecycleState: ArtifactLifecycleState.ACTIVE,
    validationOutcome: PASSED,
    activation: { validationOutcome: PASSED },
    _count: { rules: 3, assessmentRules: 3 },
    ...overrides,
  };
}

function harness(
  found: Row | null,
  options: { sourceAdmitted?: boolean; manifestValid?: boolean } = {},
) {
  const findFirst = jest.fn(
    (args: Prisma.ComplianceRuleSetVersionFindFirstArgs) => {
      void args;
      return Promise.resolve(found);
    },
  );
  const executeRaw = jest.fn(() => Promise.resolve(1));
  const tx = {
    complianceRuleSetVersion: { findFirst },
    $executeRaw: executeRaw,
  } as unknown as Prisma.TransactionClient;
  const isVersionAdmitted = jest.fn(() =>
    Promise.resolve(options.sourceAdmitted ?? true),
  );
  const manifest = jest.fn(() =>
    Promise.resolve(options.manifestValid ?? true),
  );
  class TestableAdmission extends RuleSetAdmissionService {
    protected override manifestIsValid(): Promise<boolean> {
      return manifest();
    }
  }
  const service = new TestableAdmission({ isVersionAdmitted } as never);
  return { service, tx, findFirst, executeRaw, isVersionAdmitted, manifest };
}

describe("RuleSetAdmissionService.admitInTx", () => {
  it("admits an ACTIVE rule set for every purpose without marking it historical", async () => {
    for (const purpose of Object.values(RULE_SET_ADMISSION_PURPOSES)) {
      const { service, tx } = harness(row());
      await expect(
        service.admitInTx(tx, { requestedRuleSetVersionId: "rs-1", purpose }),
      ).resolves.toEqual({
        admitted: true,
        ruleSetVersionId: "rs-1",
        legalSourceVersionId: "ls-1",
        ruleSetDigest: "digest-1",
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        historical: false,
      });
    }
  });

  it("refuses a SUPERSEDED rule set for a CURRENT assessment", async () => {
    const { service, tx } = harness(
      row({ lifecycleState: ArtifactLifecycleState.SUPERSEDED }),
    );
    await expect(
      service.admitInTx(tx, {
        requestedRuleSetVersionId: "rs-1",
        purpose: RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT,
      }),
    ).resolves.toEqual({
      admitted: false,
      reason: RULE_SET_REJECTION_REASONS.STATE_NOT_ALLOWED_FOR_PURPOSE,
    });
  });

  it("admits a SUPERSEDED rule set for historical purposes and marks it historical", async () => {
    for (const purpose of [
      RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
      RULE_SET_ADMISSION_PURPOSES.CODE_REASSESSMENT,
      RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
    ]) {
      const { service, tx } = harness(
        row({ lifecycleState: ArtifactLifecycleState.SUPERSEDED }),
      );
      await expect(
        service.admitInTx(tx, { requestedRuleSetVersionId: "rs-1", purpose }),
      ).resolves.toMatchObject({ admitted: true, historical: true });
    }
  });

  it("never admits BUILDING or INVALID rule sets", async () => {
    for (const lifecycleState of [
      ArtifactLifecycleState.BUILDING,
      ArtifactLifecycleState.INVALID,
    ]) {
      for (const purpose of Object.values(RULE_SET_ADMISSION_PURPOSES)) {
        const { service, tx } = harness(row({ lifecycleState }));
        await expect(
          service.admitInTx(tx, { requestedRuleSetVersionId: "rs-1", purpose }),
        ).resolves.toEqual({
          admitted: false,
          reason: RULE_SET_REJECTION_REASONS.STATE_NOT_ALLOWED_FOR_PURPOSE,
        });
      }
    }
  });

  it.each([
    [
      "validation did not pass",
      { validationOutcome: ComplianceRuleSetValidationOutcome.FAILED },
      RULE_SET_REJECTION_REASONS.NOT_PASSED,
    ],
    [
      "activation record is missing",
      { activation: null },
      RULE_SET_REJECTION_REASONS.NOT_ACTIVATED,
    ],
    [
      "there are no assessment rules",
      { _count: { rules: 3, assessmentRules: 0 } },
      RULE_SET_REJECTION_REASONS.EMPTY_CATALOG,
    ],
  ] as const)("rejects when %s", async (_label, overrides, reason) => {
    const { service, tx } = harness(row(overrides));
    await expect(
      service.admitInTx(tx, {
        requestedRuleSetVersionId: "rs-1",
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      }),
    ).resolves.toEqual({ admitted: false, reason });
  });

  it("rejects when the legal source originals are not admitted", async () => {
    const { service, tx } = harness(row(), { sourceAdmitted: false });
    await expect(
      service.admitInTx(tx, {
        requestedRuleSetVersionId: "rs-1",
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      }),
    ).resolves.toEqual({
      admitted: false,
      reason: RULE_SET_REJECTION_REASONS.ORIGINAL_SOURCE_MISSING,
    });
  });

  it("rejects an invalid selected-activation manifest only when the rule set carries one", async () => {
    const withManifest = harness(
      row({ selectedPreparationResults: { selected: true } }),
      { manifestValid: false },
    );
    await expect(
      withManifest.service.admitInTx(withManifest.tx, {
        requestedRuleSetVersionId: "rs-1",
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      }),
    ).resolves.toEqual({
      admitted: false,
      reason: RULE_SET_REJECTION_REASONS.SELECTED_MANIFEST_INVALID,
    });
    const without = harness(row(), { manifestValid: false });
    await expect(
      without.service.admitInTx(without.tx, {
        requestedRuleSetVersionId: "rs-1",
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      }),
    ).resolves.toMatchObject({ admitted: true });
    expect(without.manifest).not.toHaveBeenCalled();
  });

  it("reports NOT_FOUND for an unknown requested id", async () => {
    const { service, tx } = harness(null);
    await expect(
      service.admitInTx(tx, {
        requestedRuleSetVersionId: "missing",
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
      }),
    ).resolves.toEqual({
      admitted: false,
      reason: RULE_SET_REJECTION_REASONS.NOT_FOUND,
    });
  });

  it("without a requested id resolves the ACTIVE rule set through the original eligibility filter", async () => {
    const { service, tx, findFirst } = harness(row());
    await expect(
      service.admitInTx(tx, {
        purpose: RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT,
      }),
    ).resolves.toMatchObject({ admitted: true, ruleSetVersionId: "rs-1" });
    const where = findFirst.mock.calls[0][0].where;
    expect(where).toMatchObject({
      lifecycleState: ArtifactLifecycleState.ACTIVE,
      validationOutcome: PASSED,
      rules: { some: {} },
      assessmentRules: { some: {} },
    });
  });
});

describe("RuleSetAdmissionService.allowHistoricalPinInTx", () => {
  it("opts the current transaction into historical pins through a transaction-local setting", async () => {
    const { service, tx, executeRaw } = harness(row());
    await service.allowHistoricalPinInTx(tx);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const [strings] = executeRaw.mock.calls[0] as unknown as [string[]];
    expect(strings.join("?")).toContain("lcsp.rule_set_admission");
    expect(strings.join("?")).toContain("true");
  });
});
