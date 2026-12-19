import assert from "node:assert/strict";
import test from "node:test";

import type { AssessmentSummary } from "../types/workspace.types";
import {
  groupAssessmentVersions,
  stripReassessmentSuffix,
} from "./group-assessment-versions";

function item(
  id: string,
  name: string,
  lineage?: {
    root: string;
    parent: string | null;
    version: number;
  },
): AssessmentSummary {
  return {
    id,
    name,
    lifecycle: null,
    runtime: null,
    created_at: "2026-01-01T00:00:00.000Z",
    ...(lineage
      ? {
          root_assessment_id: lineage.root,
          parent_assessment_id: lineage.parent,
          version_number: lineage.version,
        }
      : {}),
  };
}

test("nests reassessment versions under their root and keeps list order", () => {
  // Sidebar order is "most recent first": the newest version (v2) arrives before its root.
  const groups = groupAssessmentVersions([
    item("v2", "video2 (reassessment)", { root: "v1", parent: "v1", version: 2 }),
    item("solo", "video"),
    item("v1", "video2", { root: "v1", parent: null, version: 1 }),
  ]);

  assert.equal(groups.length, 2);
  assert.equal(groups[0]?.rootId, "v1");
  assert.equal(groups[0]?.title, "video2");
  assert.deepEqual(
    groups[0]?.versions.map((version) => version.id),
    ["v1", "v2"],
  );
  assert.equal(groups[0]?.latest.id, "v2");
  assert.equal(groups[1]?.rootId, "solo");
  assert.equal(groups[1]?.versions.length, 1);
});

test("falls back to the earliest loaded version name when the root is not on the page", () => {
  const groups = groupAssessmentVersions([
    item("v3", "video2 (reassessment) (reassessment)", {
      root: "gone",
      parent: "v2",
      version: 3,
    }),
    item("v2", "video2 (reassessment)", { root: "gone", parent: "gone", version: 2 }),
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.title, "video2");
  assert.equal(groups[0]?.latest.id, "v3");
});

test("stripReassessmentSuffix removes every trailing reassessment or version marker", () => {
  assert.equal(stripReassessmentSuffix("a (reassessment) (reassessment)"), "a");
  assert.equal(stripReassessmentSuffix("video2 - v2"), "video2");
  assert.equal(stripReassessmentSuffix("video2 - v3"), "video2");
  assert.equal(stripReassessmentSuffix("plain"), "plain");
});
