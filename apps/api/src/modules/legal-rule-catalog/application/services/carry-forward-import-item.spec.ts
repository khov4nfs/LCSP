import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_OPERATIVE_MODALITIES,
  LEGAL_REQUIREMENT_COVERAGE_STATES,
} from "@lcsp/contracts/compliance-rule-set";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  assessmentRuleImportRequestSchema,
  type PreparationRuleInput,
  type PreparationRuleOutput,
} from "@lcsp/contracts/legal-rule-catalog";

import { sha256Hex } from "../../../assessment/domain/domain-ids.js";
import { buildCarryForwardImportItem } from "./carry-forward-import-item.js";
import { normalizedLegalTextSha256 } from "./portable-import-resolution.js";
import { normalizeImportItem } from "./selected-output-validation.js";

const legalText = "Điều 7. Bên cung cấp phải giữ nguyên dấu máy đọc.";
const ref = {
  documentId: "LAW-134-2025-QH15",
  locator: "art-7::cl-5",
  contentSha256: `sha256:${sha256Hex(legalText)}`,
};
const ruleId = "src-base-rule";
const requirementId = `${ruleId}:preserve-mark`;

const input: PreparationRuleInput = {
  ruleId: "00000000-0000-4000-8000-000000000002",
  legalRuleId: ruleId,
  title: `Luật 134/2025/QH15 - ${ref.locator}`,
  description: "Selected rule description",
  catalogVersionId: "00000000-0000-4000-8000-000000000003",
  catalogVersion: "v1",
  catalogRevision: 3,
  legalSourceVersionId: "00000000-0000-4000-8000-000000000004",
  sourceVersion: "v1",
  indexId: "00000000-0000-4000-8000-000000000005",
  indexContentHash: "sha256:index",
  citations: [{ ...ref, chunkId: "chunk-1", content: legalText }],
};

function outputOf(withMainGroup = true): PreparationRuleOutput {
  const request = assessmentRuleImportRequestSchema.parse({
    schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
    items: [
      {
        legalRuleId: ruleId,
        legalRequirements: [
          {
            legalRequirementId: requirementId,
            title: "Giữ nguyên dấu máy đọc",
            proposition: "Không tẩy xóa dấu máy đọc bắt buộc.",
            operativePropositions: [
              {
                actor: "Nhà cung cấp",
                modality: LEGAL_OPERATIVE_MODALITIES.PROHIBITION,
                action: "Tẩy xóa dấu máy đọc bắt buộc khi xuất nội dung.",
                sourceRefs: [ref],
              },
            ],
            applicabilityConditions: ["Nội dung do hệ thống AI tạo ra."],
            qualifiers: [],
            exceptions: [],
            nonRepositoryDuty: false,
            sourceRefs: [ref],
            coverage: {
              state:
                LEGAL_REQUIREMENT_COVERAGE_STATES.COVERED_BY_ASSESSMENT_RULES,
              nonAssessableReason: null,
            },
          },
        ],
        assessmentRules: [
          {
            assessmentRuleId: `${ruleId}:check-mark`,
            concept: "Kiểm tra dấu máy đọc",
            mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
            legalRequirementIds: [requirementId],
            criteria: [
              {
                criterionId: "check-mark",
                legalRequirementIds: [requirementId],
              },
            ],
            evidenceBindings: [{ criterionId: "check-mark", kind: "REQUIRED" }],
            requiredEvidence: ["Mã hoặc test cho thấy dấu được giữ nguyên."],
            sourceRefs: [ref],
          },
        ],
      },
    ],
    excludedItems: [],
  });
  const output = normalizeImportItem(request.items[0], 0, "fixture");
  // A prepared output may predate main groups; the import contract requires one.
  return withMainGroup
    ? output
    : {
        ...output,
        assessmentRules: output.assessmentRules.map((rule) =>
          Object.fromEntries(
            Object.entries(rule).filter(([key]) => key !== "mainGroup"),
          ),
        ) as PreparationRuleOutput["assessmentRules"],
      };
}

describe("buildCarryForwardImportItem", () => {
  it("turns a stored result into a portable import item that names its authored provisions", () => {
    const built = buildCarryForwardImportItem(input, outputOf());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.item.legalRuleId).toBe(ruleId);
    expect(built.item).not.toHaveProperty("ruleId");
    expect(built.item.source).toEqual({
      provisionLocator: ref.locator,
      citations: [
        {
          documentId: ref.documentId,
          locator: ref.locator,
          normalizedContentSha256: normalizedLegalTextSha256(legalText),
        },
      ],
    });
  });

  it("keeps the legal material exactly: importing the item reproduces the stored output", () => {
    const output = outputOf();
    const built = buildCarryForwardImportItem(input, output);
    if (!built.ok) throw new Error("expected a portable item");
    expect(normalizeImportItem(built.item, 0, "carry")).toEqual(output);
  });

  it("carries a result whose rules declare no main group, as agent output does", () => {
    const output = outputOf(false);
    const built = buildCarryForwardImportItem(input, output);
    if (!built.ok) throw new Error("expected a portable item");
    expect(built.item.assessmentRules[0]).not.toHaveProperty("mainGroup");
    expect(normalizeImportItem(built.item, 0, "carry")).toEqual(output);
  });

  it("moves identities prefixed with the rule row id onto the legalRuleId prefix the import re-binds", () => {
    // Prepared results may name their identities after either the catalog row id or the legalRuleId.
    const rowPrefixed = JSON.parse(
      JSON.stringify(outputOf()).replaceAll(`${ruleId}:`, `${input.ruleId}:`),
    ) as PreparationRuleOutput;
    const built = buildCarryForwardImportItem(input, rowPrefixed);
    if (!built.ok) throw new Error("expected a portable item");
    expect(built.item.legalRequirements[0].legalRequirementId).toBe(
      `${ruleId}:preserve-mark`,
    );
    expect(built.item.assessmentRules[0].assessmentRuleId).toBe(
      `${ruleId}:check-mark`,
    );
    expect(built.item.assessmentRules[0].legalRequirementIds).toEqual([
      `${ruleId}:preserve-mark`,
    ]);
    expect(JSON.stringify(built.item)).not.toContain(input.ruleId);
  });

  it("is not portable when the stored output has no assessment rules", () => {
    const output = { ...outputOf(), assessmentRules: [] };
    expect(buildCarryForwardImportItem(input, output)).toEqual({ ok: false });
  });

  it("omits the provision locator when the title does not end with a cited locator", () => {
    const built = buildCarryForwardImportItem(
      { ...input, title: "Một tiêu đề khác" },
      outputOf(),
    );
    if (!built.ok) throw new Error("expected a portable item");
    expect(built.item.source).not.toHaveProperty("provisionLocator");
  });
});
