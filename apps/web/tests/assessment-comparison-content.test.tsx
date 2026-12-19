import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  assessmentComparisonSchema,
  CHANGE_FACTORS as F,
  CHANGE_FACTOR_STATES as S,
  COMPARISON_SNAPSHOT_SOURCES,
} from "@lcsp/contracts/assessment-domain";
import { resolveMessage } from "@lcsp/i18n";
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
    "+6",
    "Combined logging control",
    "Application logging control",
    "Infrastructure logging control",
  ]) {
    assert(markup.includes(value), value);
  }
  for (const key of [
    "assessment.comparison.improved",
    "assessment.comparison.regressed",
    "assessment.comparison.issueRemains",
    "assessment.comparison.applicability.BECAME_APPLICABLE",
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
