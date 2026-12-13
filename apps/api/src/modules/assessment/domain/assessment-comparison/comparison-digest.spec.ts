import { describe, expect, it } from "@jest/globals";
import {
  computeComparisonDigest,
  computeLineageDigest,
} from "./comparison-digest.js";

describe("comparison digests", () => {
  const a = "a".repeat(64),
    b = "b".repeat(64);
  it("is deterministic and depends on both report digests and lineage", () => {
    const base = computeComparisonDigest({
      baseReportDigest: a,
      targetReportDigest: b,
      lineageDigest: a,
    });
    expect(base).toBe(
      computeComparisonDigest({
        baseReportDigest: a,
        targetReportDigest: b,
        lineageDigest: a,
      }),
    );
    expect(base).not.toBe(
      computeComparisonDigest({
        baseReportDigest: b,
        targetReportDigest: a,
        lineageDigest: a,
      }),
    );
    expect(base).not.toBe(
      computeComparisonDigest({
        baseReportDigest: a,
        targetReportDigest: b,
        lineageDigest: b,
      }),
    );
    expect(base).toMatch(/^[a-f0-9]{64}$/);
  });
  it("lineage digest ignores edge order but reflects verification state", () => {
    const e1 = {
      sourceRuleId: "A",
      targetRuleId: "B",
      groupId: null,
      relationship: "REPLACED",
      verificationState: "PENDING_ADMIN_REVIEW",
    } as const;
    const e2 = {
      sourceRuleId: "C",
      targetRuleId: null,
      groupId: null,
      relationship: "REMOVED",
      verificationState: "AUTO_VERIFIED",
    } as const;
    expect(computeLineageDigest([e1, e2])).toBe(computeLineageDigest([e2, e1]));
    expect(computeLineageDigest([e1, e2])).not.toBe(
      computeLineageDigest([
        { ...e1, verificationState: "ADMIN_VERIFIED" },
        e2,
      ]),
    );
  });
});
