import { describe, expect, it, jest } from "@jest/globals";
import {
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_CHANGE_SIGNALS,
  RULE_COMPARISON_VERDICTS as V,
  RULE_LINEAGE_RELATIONSHIPS as R,
  RULE_LINEAGE_VERIFICATION_STATES as S,
  RULE_TRANSITIONS as T,
  assessmentComparisonSchema,
} from "@lcsp/contracts/assessment-domain";
import type { AssessmentRuleLineageService } from "../../../compliance-rule-set/application/services/assessment-rule-lineage.service.js";
import type {
  ComparisonSnapshot,
  LineageEdge,
} from "../../domain/assessment-comparison/types.js";
import { sha256Hex } from "../../domain/domain-ids.js";
import type { AssessmentComparisonSnapshotLoader } from "../../infrastructure/persistence/assessment-comparison-snapshot.loader.js";
import { AssessmentComparisonService } from "./assessment-comparison.service.js";

const request = {
  baseAssessmentId: "base",
  targetAssessmentId: "target",
  ownerId: "owner",
  correlationId: "trace",
};
const snapshot = (
  id: string,
  ruleId: string,
  verdict: ComparisonSnapshot["rules"][number]["verdict"],
  set = "set",
  live = false,
): ComparisonSnapshot => ({
  assessmentId: id,
  name: id,
  createdAt: new Date(0).toISOString(),
  snapshotSource: live
    ? COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS
    : COMPARISON_SNAPSHOT_SOURCES.FINAL_REPORT,
  reportArtifactId: live ? null : "49b68a54-2502-4a79-b705-a3756344b5ef",
  reportDigest: live ? null : sha256Hex(id),
  snapshotDigest: sha256Hex(id),
  ruleSetVersionId: set,
  ruleSetVersion: "1",
  ruleSetDigest: set,
  legalSourceVersionId: "legal",
  repositoryCommit: "commit",
  repositorySetDigest: null,
  scopeMode: "FULL",
  attribution: {
    repositoryPin: "commit",
    legalSourceVersionId: "legal",
    ruleSetVersionId: set,
    ruleSetDigest: set,
    businessFactsDigest: "facts",
    models: null,
    rootAgentVersion: null,
  },
  rules: [
    {
      assessmentRuleId: ruleId,
      assessmentRuleVersion: "1",
      contentDigest: "digest",
      concept: ruleId,
      mainGroup: null,
      inScope: true,
      verdict,
      legalRequirementIds: [],
      legalCitationKeys: [],
    },
  ],
});

function fixture(
  target = snapshot("target", "rule", V.COMPLIANT),
  edges: LineageEdge[] = [],
) {
  const base = snapshot("base", "rule", V.NON_COMPLIANT);
  const assertOwnedPair = jest
    .fn<() => Promise<void>>()
    .mockResolvedValue(undefined);
  const load = jest.fn(({ assessmentId }: { assessmentId: string }) =>
    Promise.resolve(assessmentId === "base" ? base : target),
  );
  const ensure = jest.fn(() => Promise.resolve(edges));
  const service = new AssessmentComparisonService(
    { load, assertOwnedPair } as unknown as AssessmentComparisonSnapshotLoader,
    { ensure } as unknown as AssessmentRuleLineageService,
  );
  return { service, assertOwnedPair, load, ensure, base, target };
}

describe("assessment comparison service", () => {
  it("pairs same-set rules and exports bytes pinned to the original digests", async () => {
    const { service, base, target, ensure } = fixture();
    const before = structuredClone({ base, target });
    const comparison = await service.compare(request);
    const exported = await service.exportComparison(request);
    expect(
      assessmentComparisonSchema.parse(
        JSON.parse(exported.content.toString("utf8")),
      ),
    ).toEqual(comparison);
    expect(exported.contentSha256).toEqual(
      sha256Hex(exported.content.toString("utf8")),
    );
    expect(exported.filename).toEqual("assessment-comparison-base-target.json");
    expect(comparison.base.reportDigest).toEqual(base.reportDigest);
    expect(comparison.target.reportDigest).toEqual(target.reportDigest);
    expect(comparison.rules).toEqual([
      expect.objectContaining({
        previousRuleId: "rule",
        currentRuleId: "rule",
        transition: T.IMPROVED,
      }),
    ]);
    expect(ensure).not.toHaveBeenCalled();
    expect({ base, target }).toEqual(before);
  });

  it("uses a trusted replacement to pair changed rule IDs", async () => {
    const { service } = fixture(
      snapshot("target", "renamed", V.COMPLIANT, "new-set"),
      [
        {
          sourceRuleId: "rule",
          targetRuleId: "renamed",
          groupId: null,
          relationship: R.REPLACED,
          verificationState: S.ADMIN_VERIFIED,
        },
      ],
    );
    const result = await service.compare(request);
    expect(result.rules).toEqual([
      expect.objectContaining({
        previousRuleId: "rule",
        currentRuleId: "renamed",
        changeSignals: [RULE_CHANGE_SIGNALS.REPLACED_VIA_LINEAGE],
      }),
    ]);
  });

  it("stops before report reads and lineage when the pair is inaccessible", async () => {
    const { service, assertOwnedPair, load, ensure } = fixture();
    const notFound = new Error("missing");
    assertOwnedPair.mockRejectedValueOnce(notFound);
    await expect(service.compare(request)).rejects.toBe(notFound);
    expect(load).not.toHaveBeenCalled();
    expect(ensure).not.toHaveBeenCalled();
  });

  it("returns a conflict-free validation problem when a report is compared to itself", async () => {
    const { service, assertOwnedPair } = fixture();
    await expect(
      service.compare({ ...request, targetAssessmentId: "base" }),
    ).rejects.toMatchObject({ response: { problem: { status: 400 } } });
    expect(assertOwnedPair).not.toHaveBeenCalled();
  });
});
