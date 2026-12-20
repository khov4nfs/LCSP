import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RULE_DECISION_REFERENCE_TYPES } from "@lcsp/contracts/assessment";
import {
  assessmentComparisonSchema,
  RULE_COMPARISON_VERDICTS,
  CHANGE_FACTORS as F,
  CHANGE_FACTOR_STATES as S,
  COMPARISON_SNAPSHOT_SOURCES,
  RULE_APPLICABILITY_CHANGES,
} from "@lcsp/contracts/assessment-domain";
import { resolveMessage } from "@lcsp/i18n";
import { ComparisonRuleDetails } from "../src/features/assessment-comparison/components/molecules/comparison-rule-details";
import { ComparisonRuleRow } from "../src/features/assessment-comparison/components/molecules/comparison-rule-row";
import { AssessmentComparisonContent } from "../src/features/assessment-comparison/components/organisms/assessment-comparison-view";
import type { ComparisonCopy } from "../src/features/assessment-comparison/types/comparison.types";
import { reassessmentCopy } from "../src/features/assessment-reassessment/utils/reassessment-copy";

const mock = new URL(
  "../src/public/assets/mocks/assessment-comparison.json",
  import.meta.url,
);
const comparison = assessmentComparisonSchema.parse(
  JSON.parse(readFileSync(mock, "utf8")),
);
const copy: ComparisonCopy = (key, values) =>
  reassessmentCopy("en", key, values);

test("sidebar shows only the ordered verdict badges and collapses equal verdicts", () => {
  const V = RULE_COMPARISON_VERDICTS;
  const viCopy: ComparisonCopy = (key, values) =>
    reassessmentCopy("vi", key, values);
  // Exercise applicability changes and both directions of a missing run.
  const render = (
    previousVerdict: (typeof V)[keyof typeof V],
    currentVerdict: (typeof V)[keyof typeof V],
  ) =>
    renderToStaticMarkup(
      <ComparisonRuleRow
        rule={{
          ...comparison.rules[0],
          previousRuleId: "before-rule",
          currentRuleId: "after-rule",
          previousVerdict,
          currentVerdict,
          applicabilityChange: RULE_APPLICABILITY_CHANGES.BECAME_NOT_APPLICABLE,
        }}
        copy={viCopy}
        selectedRuleKey={null}
        onSelectRule={() => {}}
      />,
    );
  for (const [before, after] of [
    [V.COMPLIANT, V.NOT_APPLICABLE],
    [V.COMPLIANT, V.NOT_RUN],
    [V.NOT_RUN, V.COMPLIANT],
    [V.COMPLIANT, V.COMPLIANT],
  ] as const) {
    const markup = render(before, after);
    const badges = [
      ...markup.matchAll(/data-slot="badge"[^>]*>([^<]+)<\/span>/gu),
    ].map((match) => match[1]);
    const expected = [before, ...(before === after ? [] : [after])].map(
      (verdict) => viCopy(`assessment.comparison.verdict.${verdict}`),
    );
    assert.deepEqual(badges, expected);
    assert.doesNotMatch(
      markup,
      /Kết luận trước|Kết luận hiện tại|Chuyển sang không áp dụng|Có thay đổi|Không thay đổi/u,
    );
    assert.equal(markup.includes("lucide-arrow-right"), before !== after);
  }
});

test("comparison removes copied reference metadata from both explanations and keeps their evidence", () => {
  const client = new QueryClient();
  const rule = {
    ...comparison.rules[0],
    previousRuleId: "before-rule",
    currentRuleId: "after-rule",
    previousDecisionId: "before-decision",
    currentDecisionId: "after-decision",
    previousVerdict: RULE_COMPARISON_VERDICTS.NOT_APPLICABLE,
    currentVerdict: RULE_COMPARISON_VERDICTS.NOT_APPLICABLE,
  };
  const base = { ...comparison.base, reportArtifactId: null };
  const target = { ...comparison.target, reportArtifactId: null };
  // Use pinned live decisions with distinct locators so each side must retain its own evidence.
  for (const [side, label] of [
    [base, "before"],
    [target, "after"],
  ] as const) {
    const decisionId = `${label}-decision`;
    client.setQueryData(
      ["assessment", side.assessmentId, "comparison-decision", decisionId],
      {
        decisionId,
        assessmentId: side.assessmentId,
        assessmentRuleId: `${label}-rule`,
        concept: "",
        legalIntent: "",
        applicabilityGuidance: "",
        rationale: `Explanation ${label}.", "references": [{"id":"${label}-private-id","type":"${RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE}"}]`,
        applicabilityFindings: [],
        criteria: [],
        findings: [],
        evidence: [
          { evidenceId: decisionId, safeLocator: `src/${label}.ts:1-2` },
        ],
        legalReferences: [
          {
            documentId: "469480-1778814202-v1-1779067280-signed",
            locator: "art-18::cl-2::pt-a",
          },
        ],
        requirements: [],
      },
    );
  }
  const markup = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ComparisonRuleDetails
        rule={rule}
        reports={{ base, target }}
        copy={copy}
        onBack={() => {}}
      />
    </QueryClientProvider>,
  );
  assert.doesNotMatch(markup, /references|private-id/u);
  // Both sides use result-style evidence cards and readable legal addresses.
  assert.equal(markup.match(/data-slot="evidence-link-card"/gu)?.length, 2);
  assert.doesNotMatch(markup, /469480-1778814202|art-18::cl-2::pt-a/u);
  assert.match(markup, /Điều 18, Khoản 2, Điểm a/u);
  for (const label of ["before", "after"]) {
    assert(markup.includes(`Explanation ${label}.`));
    assert(markup.includes(`src/${label}.ts:1-2`));
  }
});

test("composes comparison panels with the shared card primitives", () => {
  const markup = renderToStaticMarkup(
    React.createElement(AssessmentComparisonContent, {
      comparison,
      copy,
      locale: "en",
    }),
  );
  assert.match(markup, /data-slot="card"/u);
  assert.match(markup, /data-slot="card-header"/u);
  assert.match(markup, /data-slot="card-content"/u);
  assert.match(markup, /<a\b[^>]*\bdownload=""/u);
  assert.doesNotMatch(markup, /<a\b[^>]*\brole="button"/u);
});

test("shows both common-rule ratios, compound lineage and localized comparison limits", () => {
  const markup = renderToStaticMarkup(
    React.createElement(AssessmentComparisonContent, {
      comparison,
      copy,
      locale: "en",
    }),
  );
  for (const value of [
    "60%",
    "80%",
    "18/30 compliant",
    "24/30 compliant",
    "Combined logging control",
    "Application logging control",
    "Infrastructure logging control",
  ]) {
    assert(markup.includes(value), value);
  }
  for (const key of [
    "assessment.comparison.verdictChanged",
    "assessment.comparison.verdictUnchanged",
    "assessment.comparison.scope.notEquivalent",
    "assessment.comparison.statutoryNotice",
    "assessment.comparison.attribution.noCause",
    "assessment.comparison.reason.SPLIT_OR_MERGED",
  ] as const) {
    assert(markup.includes(resolveMessage("en", key)), key);
  }
  assert(
    !markup.includes(
      copy("assessment.comparison.attribution.sole", {
        factor: copy("assessment.comparison.factor.REPOSITORY"),
      }),
    ),
  );
});

test("equivalent scope hides the scope notice and only an observed sole candidate is shown", () => {
  const current = structuredClone(comparison);
  current.scope = {
    equivalent: true,
    sameRuleSet: true,
    onlyInBaseScope: [],
    onlyInTargetScope: [],
  };
  current.attribution = {
    changedFactors: [F.REPOSITORY],
    unknownFactors: [],
    causeEstablished: false,
    soleCandidate: F.REPOSITORY,
    factors: {
      ...current.attribution.factors,
      RULE_SET: S.UNCHANGED,
      MODEL: S.UNCHANGED,
      INSTRUCTION: S.UNCHANGED,
    },
  };
  const markup = renderToStaticMarkup(
    React.createElement(AssessmentComparisonContent, {
      comparison: current,
      copy,
      locale: "en",
    }),
  );
  assert(!markup.includes(copy("assessment.comparison.statutoryNotice")));
  assert(markup.includes(copy("assessment.comparison.attribution.noCause")));
  assert(
    markup.includes(
      copy("assessment.comparison.attribution.sole", {
        factor: copy("assessment.comparison.factor.REPOSITORY"),
      }),
    ),
  );
});

test("shows provisional notice and live-decision fallback labels when a side lacks a final report", () => {
  const provisional = assessmentComparisonSchema.parse({
    ...comparison,
    isProvisional: true,
    target: {
      ...comparison.target,
      snapshotSource: COMPARISON_SNAPSHOT_SOURCES.LIVE_DECISIONS,
      reportArtifactId: null,
      reportDigest: null,
    },
  });
  const markup = renderToStaticMarkup(
    React.createElement(AssessmentComparisonContent, {
      comparison: provisional,
      copy,
      locale: "en",
      onRefresh: () => {},
    }),
  );
  assert(markup.includes(copy("assessment.comparison.provisionalNotice")));
  assert(markup.includes(copy("assessment.comparison.sourceLive")));
  assert(markup.includes(copy("assessment.comparison.digest.unpublished")));
  assert(markup.includes(copy("assessment.comparison.refresh")));
});

test("attribution lists only observed changes and hides the panel when there are none", () => {
  const current = structuredClone(comparison);
  current.attribution.changedFactors = [F.REPOSITORY];
  current.attribution.unknownFactors = [F.MODEL];
  current.attribution.soleCandidate = null;
  current.attribution.factors = {
    ...current.attribution.factors,
    REPOSITORY: S.CHANGED,
    MODEL: S.UNKNOWN,
    RULE_SET: S.UNCHANGED,
  };
  const render = () =>
    renderToStaticMarkup(
      React.createElement(AssessmentComparisonContent, {
        comparison: current,
        copy,
        locale: "en",
      }),
    );

  // Only confirmed changes belong in the attribution list.
  const panel = render().match(
    /<section aria-labelledby="comparison-attribution">.*?<\/section>/u,
  )?.[0];
  assert(panel);
  assert(panel.includes(copy("assessment.comparison.factor.REPOSITORY")));
  assert.equal(panel.match(/<dt>/gu)?.length, 1);

  current.attribution.changedFactors = [];
  current.attribution.factors.REPOSITORY = S.UNCHANGED;
  assert.doesNotMatch(render(), /aria-labelledby="comparison-attribution"/u);
});
