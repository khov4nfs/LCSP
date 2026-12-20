import { expect, it } from "@jest/globals";
import { performance } from "node:perf_hooks";
import { stripSerializedFindingReferences } from "../src/assessment-report/finding-narrative.ts";
import { RULE_DECISION_REFERENCE_TYPES } from "../src/assessment/agentic-runtime.ts";

it("preserves a malformed reference suffix with long whitespace within a bounded processing time", () => {
  // Bound the work even if the optional wrapper brace is missing after the whitespace.
  const original = `Reviewed.", "references": []${"\t".repeat(64_000)}x`;
  const started = performance.now();
  const result = stripSerializedFindingReferences(original);
  const elapsed = performance.now() - started;

  expect(result).toBe(original);
  expect(elapsed).toBeLessThan(750);
});

it("strips valid typed references with or without the copied closing brace", () => {
  // A trailing brace belongs to the copied wrapper, not to the references array.
  const references = JSON.stringify([
    { id: "e1", type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE },
  ]);
  const original = `Reviewed.", "references": ${references}`;

  expect(stripSerializedFindingReferences(original)).toBe("Reviewed.");
  expect(stripSerializedFindingReferences(`${original}\t }\n`)).toBe(
    "Reviewed.",
  );
});
