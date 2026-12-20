import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";

import type { AssessmentReportRepositoryPresentation } from "@lcsp/contracts/assessment-report";

import { ReportRepositorySet } from "../src/features/assessment-runtime/components/molecules/report-repository-set.tsx";
import { ReportApplicabilityGuidance } from "../src/features/assessment-runtime/components/molecules/report-applicability-guidance.tsx";
import { copy } from "../src/features/assessment-runtime/utils/conversation-copy.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { render } from "./support/dom.ts";

const digest = `sha256:${"7".repeat(64)}`;

test("report guidance shows structured conditions and exceptions without generated metadata", () => {
  setAppLocale("vi");
  // Stored reports may contain both the generated agent prompt and the structured scope.
  const view = render(
    <ReportApplicabilityGuidance
      detail={{
        applicabilityGuidance:
          "LegalRequirement: internal-id\nSource binding: internal-hash",
        conditions: ["Nội dung được cung cấp công khai."],
        qualifiers: [],
        exceptions: ["Nội dung chỉ sử dụng nội bộ."],
      }}
    />,
  );
  const text = view.textContent ?? "";
  assert.match(text, /Điều kiện áp dụng/);
  assert.match(text, /Ngoại lệ/);
  assert.match(text, /Nội dung được cung cấp công khai/);
  assert.match(text, /Nội dung chỉ sử dụng nội bộ/);
  assert.doesNotMatch(text, /LegalRequirement|internal-hash/);
});

function repository(
  overrides: Partial<AssessmentReportRepositoryPresentation> = {},
): AssessmentReportRepositoryPresentation {
  return {
    repositoryKey: "web",
    ordinal: 0,
    repositoryFullName: "acme/web-app",
    repositorySnapshotId: "snapshot-web",
    repositoryCommit: "a".repeat(40),
    sourcePathPrefix: null,
    sourceScope: {
      mode: "WHOLE_REPOSITORY",
      visibility: "KNOWN_FULL",
      sourcePathPrefix: null,
      excludedPaths: [],
      limitationReasons: [],
      searchCoverageEvidenceIds: [],
    },
    evidenceIds: ["e1", "e2"],
    ...overrides,
  };
}

test("every pinned repository is listed with business-readable scope, visibility, and evidence count without hashes or commits", () => {
  setAppLocale("en");
  const view = render(
    <ReportRepositorySet
      repositorySetDigest={digest}
      repositories={[
        repository(),
        repository({
          repositoryKey: "api",
          ordinal: 1,
          repositoryFullName: "acme/billing-api",
          repositoryCommit: "c".repeat(40),
          sourcePathPrefix: "services/billing",
          evidenceIds: ["e3"],
          sourceScope: {
            mode: "SUBTREE",
            visibility: "KNOWN_LIMITED",
            sourcePathPrefix: "services/billing",
            excludedPaths: [],
            limitationReasons: ["PARTIAL_COVERAGE_RECORDED"],
            searchCoverageEvidenceIds: [],
          },
        }),
      ]}
    />,
  );
  const text = view.textContent ?? "";
  assert.ok(text.includes("acme/web-app"));
  assert.ok(text.includes("acme/billing-api"));
  assert.ok(text.includes("services/billing"));
  assert.ok(text.includes("Entire repository"));
  assert.ok(
    text.includes(
      "Selected directory · Limited visibility (Only partial search coverage was recorded)",
    ),
  );
  assert.ok(text.includes("Whole repository · Full visibility"));
  // Technical digests, commit hashes, and raw enum codes should not appear in customer view.
  assert.ok(!text.includes(digest));
  assert.ok(!text.includes("c".repeat(40)));
  assert.ok(!text.includes("WHOLE_REPOSITORY"));
  assert.ok(!text.includes("KNOWN_FULL"));
  assert.ok(!text.includes("SUBTREE"));
  assert.ok(!text.includes("KNOWN_LIMITED"));
  assert.ok(!text.includes("PARTIAL_COVERAGE_RECORDED"));
  assert.equal(view.querySelectorAll("li").length, 2);
});

test("the repository set heading is localized", () => {
  setAppLocale("vi");
  const view = render(
    <ReportRepositorySet
      repositorySetDigest={digest}
      repositories={[repository()]}
    />,
  );
  const heading = copy("labels.repositories", {}, "vi");
  assert.notEqual(heading, copy("labels.repositories", {}, "en"));
  assert.ok((view.textContent ?? "").includes(heading));
  setAppLocale("en");
});

test("nothing is rendered without repositories", () => {
  setAppLocale("en");
  const view = render(
    <ReportRepositorySet repositorySetDigest={digest} repositories={[]} />,
  );
  assert.equal(view.querySelector("[data-slot='report-repository-set']"), null);
});
