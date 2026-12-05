import { describe, expect, it, jest } from "@jest/globals";
import { RULE_CATALOG_GROUP_IDS as Groups } from "@lcsp/contracts/assessment-domain";
import { RULE_SET_DIFF_CHANGE_KINDS as K } from "@lcsp/contracts/compliance-rule-set";
import { ComplianceRuleSetDiffLoader } from "./compliance-rule-set-diff.loader.js";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const d = (c: string) => c.repeat(64);

function build(opts: {
  versions: string[];
  previous?: string | null;
  rules: Record<
    string,
    Array<{
      assessmentRuleId: string;
      contentDigest: string;
      concept: string;
      contract?: unknown;
    }>
  >;
}) {
  const tx = {
    complianceRuleSetVersion: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          where.id.in
            .filter((id) => opts.versions.includes(id))
            .map((id) => ({ id })),
        ),
      ),
    },
    complianceRuleSetActivationRecord: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          opts.previous === undefined
            ? null
            : { previousActiveRuleSetVersionId: opts.previous },
        ),
      ),
    },
    assessmentRule: {
      findMany: jest.fn(({ where }: { where: { ruleSetVersionId: string } }) =>
        Promise.resolve(opts.rules[where.ruleSetVersionId] ?? []),
      ),
    },
  };
  return new ComplianceRuleSetDiffLoader({
    $transaction: (fn: (t: unknown) => unknown) => Promise.resolve(fn(tx)),
  } as never);
}

describe("ComplianceRuleSetDiffLoader", () => {
  it("diffs against the previous active version by default", async () => {
    const loader = build({
      versions: [A, B],
      previous: B,
      rules: {
        // The changed and added rules carry the candidate group; the removed one carries the base group.
        [A]: [
          {
            assessmentRuleId: "r1",
            contentDigest: d("1"),
            concept: "C1",
            contract: { mainGroup: Groups.CONSENT_AND_NOTICE },
          },
          {
            assessmentRuleId: "r3",
            contentDigest: d("4"),
            concept: "C3",
            contract: { mainGroup: Groups.CONSENT_AND_NOTICE },
          },
        ],
        [B]: [
          { assessmentRuleId: "r1", contentDigest: d("2"), concept: "C1" },
          {
            assessmentRuleId: "r2",
            contentDigest: d("3"),
            concept: "C2",
            contract: { mainGroup: Groups.DATA_SUBJECT_RIGHTS },
          },
        ],
      },
    });
    const diff = await loader.load(A, null, "cid");
    expect(diff).toMatchObject({
      baseRuleSetVersionId: B,
      candidateRuleSetVersionId: A,
      added: 1,
      removed: 1,
      changed: 1,
      overlap: 1,
      entries: [
        { kind: K.CHANGED, mainGroup: Groups.CONSENT_AND_NOTICE },
        { kind: K.REMOVED, mainGroup: Groups.DATA_SUBJECT_RIGHTS },
        { kind: K.ADDED, mainGroup: Groups.CONSENT_AND_NOTICE },
      ],
    });
  });

  it("treats a version with no previous active as all added", async () => {
    const loader = build({
      versions: [A],
      previous: null,
      rules: {
        [A]: [{ assessmentRuleId: "r1", contentDigest: d("1"), concept: "C1" }],
      },
    });
    expect(await loader.load(A, null, "cid")).toMatchObject({
      baseRuleSetVersionId: null,
      added: 1,
    });
  });

  it("rejects an unknown or non-readable version with a 404 problem", async () => {
    const loader = build({ versions: [], rules: {} });
    await expect(loader.load(A, null, "cid")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("rejects an explicit base that is not readable history", async () => {
    const loader = build({ versions: [A], rules: {} });
    await expect(loader.load(A, B, "cid")).rejects.toMatchObject({
      status: 404,
    });
  });
});
