import { describe, expect, it } from "@jest/globals";
import {
  preparationInputFingerprint,
  matchesCurrentPreparationInput,
  isCompatibleReferenceContext,
} from "./legal-rule-catalog-shared.js";
import { preparationRuleInputSchema } from "@lcsp/contracts/legal-rule-catalog";

const input = preparationRuleInputSchema.parse({
  ruleId: "11111111-1111-4111-8111-111111111111",
  legalRuleId: "rule-1",
  title: "Rule title",
  description: "Rule description",
  catalogVersionId: "22222222-2222-4222-8222-222222222222",
  catalogVersion: "v1",
  catalogRevision: 1,
  legalSourceVersionId: "33333333-3333-4333-8333-333333333333",
  sourceVersion: "v1",
  indexId: "44444444-4444-4444-8444-444444444444",
  indexContentHash: "a".repeat(64),
  citations: [
    {
      chunkId: "chunk",
      documentId: "document",
      locator: "art-7::cl-1",
      contentSha256: "b".repeat(64),
      content: "Pinned provision",
    },
  ],
});
const stored = {
  inputSnapshot: input,
  inputFingerprint: preparationInputFingerprint(input),
};

describe("Independent preparation freshness", () => {
  it("keeps unchanged rule current across unrelated catalog edits without changing its historical digest", () => {
    const current = {
      ...input,
      catalogRevision: 2,
      citations: input.citations.map((ref) => ({ ...ref, content: "" })),
    };
    expect(matchesCurrentPreparationInput(stored, current)).toBe(true);
    expect(preparationInputFingerprint(current)).not.toBe(
      stored.inputFingerprint,
    );
    expect(preparationInputFingerprint(input)).toBe(stored.inputFingerprint);
  });
  it("rejects real input changes and corrupted historical fingerprints", () => {
    for (const current of [
      { ...input, title: "Changed" },
      { ...input, description: "Changed" },
      { ...input, indexContentHash: "c".repeat(64) },
      {
        ...input,
        citations: input.citations.map((ref) => ({
          ...ref,
          contentSha256: "d".repeat(64),
        })),
      },
    ])
      expect(matchesCurrentPreparationInput(stored, current)).toBe(false);
    expect(
      matchesCurrentPreparationInput(
        { ...stored, inputFingerprint: "e".repeat(64) },
        input,
      ),
    ).toBe(false);
    expect(
      matchesCurrentPreparationInput({ ...stored, inputSnapshot: {} }, input),
    ).toBe(false);
  });
});

// A new source hierarchy is pinned in full, including nested metadata; old snapshots remain readable.
it("binds complete hierarchy metadata without altering legacy fingerprints", () => {
  const withMetadata = preparationRuleInputSchema.parse({
    ...input,
    citations: input.citations.map((ref) => ({
      ...ref,
      hierarchy: {
        articleNumber: "7",
        clauseNumber: "2",
        pointLabel: "b",
        clauseLeadIn: "Pinned lead-in",
        nested: { level: "subpoint", label: "i" },
      },
    })),
  });
  expect(withMetadata.citations[0]?.hierarchy).toEqual({
    articleNumber: "7",
    clauseNumber: "2",
    pointLabel: "b",
    clauseLeadIn: "Pinned lead-in",
    nested: { level: "subpoint", label: "i" },
  });
  expect(preparationInputFingerprint(withMetadata)).not.toBe(
    stored.inputFingerprint,
  );
  expect(matchesCurrentPreparationInput(stored, input)).toBe(true);
  expect(matchesCurrentPreparationInput(stored, withMetadata)).toBe(false);
});

it("accepts previously pinned referenceContext when current transitive graph is a superset on the same materialization", () => {
  const ref1 = {
    referenceId: "ref-1",
    resolutionState: "RESOLVED",
    target: { locator: "/doc/art-17/cl-1", content: "Clause 1" },
  };
  const ref2 = {
    referenceId: "ref-2",
    resolutionState: "RESOLVED",
    target: { locator: "/law/art-11/cl-2", content: "Clause 2" },
  };
  const pinned = { materializationId: "mat-1", references: [ref1] };
  const expanded = { materializationId: "mat-1", references: [ref1, ref2] };
  const changedMat = { materializationId: "mat-2", references: [ref1, ref2] };
  const changedRef = {
    materializationId: "mat-1",
    references: [
      { ...ref1, target: { ...ref1.target, content: "Edited" } },
      ref2,
    ],
  };

  expect(isCompatibleReferenceContext(pinned, expanded)).toBe(true);
  expect(isCompatibleReferenceContext(pinned, changedMat)).toBe(false);
  expect(isCompatibleReferenceContext(pinned, changedRef)).toBe(false);
});
