import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS,
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  ASSESSMENT_RULE_IMPORT_UNMATCHED_REASONS as UNMATCHED,
  assessmentRuleImportRequestSchema,
  type PreparationRuleInput,
} from "@lcsp/contracts/legal-rule-catalog";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import { sha256Hex } from "../../../assessment/domain/domain-ids.js";
import {
  legalTextFingerprints,
  normalizedLegalTextSha256,
  resolvePortableImport,
} from "./portable-import-resolution.js";

const lawText = "Điều 7. Bên cung cấp phải\r\ngiữ nguyên  dấu máy đọc.";
// The same provision extracted from another file format: different line breaks and spacing.
const sameLawOtherFormat =
  "Điều 7.  Bên cung cấp phải giữ nguyên dấu máy đọc.\n";
const changedLaw = "Điều 7. Bên cung cấp phải giữ nguyên dấu nhận diện.";
const oldRef = {
  documentId: "2026-40-134-2025-qh15",
  locator: "art-7::cl-5",
  contentSha256: `sha256:${sha256Hex(lawText)}`,
};

function entry(
  id: string,
  legalRuleId: string,
  documentId: string,
  chunkId: string,
  locator = oldRef.locator,
): {
  id: string;
  legalRuleId: string;
  title: string;
  input: PreparationRuleInput;
} {
  return {
    id,
    legalRuleId,
    title: `${documentId} - ${locator}`,
    input: {
      ruleId: id,
      legalRuleId,
      title: "rule",
      description: "rule",
      catalogVersionId: "00000000-0000-4000-8000-0000000000c1",
      catalogVersion: "v2",
      catalogRevision: 1,
      legalSourceVersionId: "00000000-0000-4000-8000-0000000000a2",
      sourceVersion: "v2",
      indexId: "00000000-0000-4000-8000-0000000000d1",
      indexContentHash: "sha256:index",
      citations: [
        {
          chunkId,
          documentId,
          locator,
          contentSha256: `sha256:target-${chunkId}`,
          content: "",
        },
      ],
    },
  };
}

function tx(contents: Record<string, string>) {
  const findMany = jest
    .fn<(args: { where: { id: { in: string[] } } }) => Promise<unknown[]>>()
    .mockImplementation((args) =>
      Promise.resolve(
        args.where.id.in.map((id) => ({ id, content: contents[id] ?? "" })),
      ),
    );
  return { client: { legalDocumentChunk: { findMany } } as never, findMany };
}

function portableRequest(extra: Record<string, unknown> = {}) {
  const requirementId = "src-old:keep-mark";
  return assessmentRuleImportRequestSchema.parse({
    schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
    items: [
      {
        legalRuleId: "src-old",
        source: {
          citations: [
            {
              documentId: oldRef.documentId,
              locator: oldRef.locator,
              normalizedContentSha256: normalizedLegalTextSha256(lawText),
            },
          ],
        },
        legalRequirements: [
          {
            legalRequirementId: requirementId,
            title: "Giữ dấu",
            proposition: "Phải giữ nguyên dấu máy đọc.",
            operativePropositions: [
              {
                actor: "Bên cung cấp",
                modality: "DUTY",
                action: "Giữ nguyên dấu máy đọc",
                sourceRefs: [oldRef],
              },
            ],
            applicabilityConditions: ["Hệ thống AI tạo nội dung"],
            qualifiers: [],
            exceptions: [],
            nonRepositoryDuty: false,
            sourceRefs: [oldRef],
            coverage: {
              state: "COVERED_BY_ASSESSMENT_RULES",
              nonAssessableReason: null,
            },
          },
        ],
        assessmentRules: [
          {
            assessmentRuleId: "src-old:check-mark",
            concept: "Kiểm tra dấu",
            mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
            legalRequirementIds: [requirementId],
            criteria: [
              { criterionId: "mark", legalRequirementIds: [requirementId] },
            ],
            evidenceBindings: [{ criterionId: "mark", kind: "REQUIRED" }],
            requiredEvidence: ["Mã nguồn giữ nguyên dấu."],
            sourceRefs: [oldRef],
          },
        ],
      },
    ],
    excludedItems: [
      {
        legalRuleId: "src-old-def",
        source: {
          citations: [
            {
              documentId: oldRef.documentId,
              locator: "art-3::cl-1",
              normalizedContentSha256:
                normalizedLegalTextSha256("Giải thích từ ngữ."),
            },
          ],
        },
        reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
        reason: "Định nghĩa.",
      },
    ],
    ...extra,
  });
}

describe("normalizedLegalTextSha256", () => {
  it("ignores presentation differences but not wording", () => {
    expect(normalizedLegalTextSha256(lawText)).toBe(
      normalizedLegalTextSha256(sameLawOtherFormat),
    );
    expect(normalizedLegalTextSha256("a\u00a0b\u200bc")).toBe(
      normalizedLegalTextSha256("a b c"),
    );
    expect(normalizedLegalTextSha256(lawText)).not.toBe(
      normalizedLegalTextSha256(changedLaw),
    );
  });
});

describe("resolvePortableImport", () => {
  it("leaves a document that already names this catalog's rules untouched and reads nothing", async () => {
    const request = portableRequest();
    const { client, findMany } = tx({});
    const resolved = await resolvePortableImport(client, request, [
      entry("00000000-0000-4000-8000-000000000001", "src-old", "x", "c1"),
      entry(
        "00000000-0000-4000-8000-000000000002",
        "src-old-def",
        "x",
        "c2",
        "art-3::cl-1",
      ),
    ]);
    expect(resolved.request).toBe(request);
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.rebound).toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("re-binds an entry onto the rule with the same locator and identical normalized text", async () => {
    const { client } = tx({
      c1: sameLawOtherFormat,
      c2: "Giải thích  từ ngữ.",
      c3: changedLaw,
    });
    const resolved = await resolvePortableImport(client, portableRequest(), [
      // Another document cites the same locator with different text and must not be chosen.
      entry(
        "00000000-0000-4000-8000-000000000003",
        "src-other-doc",
        "116-2025-qh15",
        "c3",
      ),
      entry(
        "00000000-0000-4000-8000-000000000001",
        "src-new",
        "134-2025-qh15",
        "c1",
      ),
      entry(
        "00000000-0000-4000-8000-000000000002",
        "src-new-def",
        "134-2025-qh15",
        "c2",
        "art-3::cl-1",
      ),
    ]);
    expect(resolved.unmatched).toEqual([]);
    // The caller can tell which authored rule each target rule came from, e.g. to record where a result was carried from.
    expect(resolved.rebound).toEqual([{ from: "src-old", to: "src-new" }]);
    const [item] = resolved.request.items;
    const newRef = {
      documentId: "134-2025-qh15",
      locator: oldRef.locator,
      contentSha256: "sha256:target-c1",
    };
    expect(item.legalRuleId).toBe("src-new");
    expect(item).not.toHaveProperty("source");
    expect(item.legalRequirements[0].legalRequirementId).toBe(
      "src-new:keep-mark",
    );
    expect(item.legalRequirements[0].sourceRefs).toEqual([newRef]);
    expect(
      item.legalRequirements[0].operativePropositions?.[0]?.sourceRefs,
    ).toEqual([newRef]);
    expect(item.assessmentRules[0]).toMatchObject({
      assessmentRuleId: "src-new:check-mark",
      legalRequirementIds: ["src-new:keep-mark"],
      sourceRefs: [newRef],
      criteria: [
        { criterionId: "mark", legalRequirementIds: ["src-new:keep-mark"] },
      ],
    });
    // Legal wording is copied unchanged.
    expect(item.legalRequirements[0].proposition).toBe(
      "Phải giữ nguyên dấu máy đọc.",
    );
    expect(resolved.request.excludedItems).toEqual([
      {
        legalRuleId: "src-new-def",
        reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
        reason: "Định nghĩa.",
      },
    ]);
  });

  it("skips and reports entries whose text changed, whose provision is missing, or that match several rules", async () => {
    const changed = await resolvePortableImport(
      tx({ c1: changedLaw }).client,
      portableRequest(),
      [
        entry(
          "00000000-0000-4000-8000-000000000001",
          "src-new",
          "134-2025-qh15",
          "c1",
        ),
      ],
    );
    expect(changed.request.items).toEqual([]);
    expect(changed.request.excludedItems).toEqual([]);
    expect(changed.unmatched).toEqual([
      {
        legalRuleId: "src-old",
        excluded: false,
        reason: UNMATCHED.SOURCE_TEXT_CHANGED,
      },
      {
        legalRuleId: "src-old-def",
        excluded: true,
        reason: UNMATCHED.NOT_IN_CATALOG,
      },
    ]);

    const ambiguous = await resolvePortableImport(
      tx({ c1: lawText, c4: lawText }).client,
      portableRequest({ excludedItems: [] }),
      [
        entry("00000000-0000-4000-8000-000000000001", "src-a", "doc-a", "c1"),
        entry("00000000-0000-4000-8000-000000000004", "src-b", "doc-b", "c4"),
      ],
    );
    expect(ambiguous.unmatched).toEqual([
      { legalRuleId: "src-old", excluded: false, reason: UNMATCHED.AMBIGUOUS },
    ]);
  });
  it("tells apart rules citing the same text by the authored provision locator", async () => {
    const request = portableRequest({ excludedItems: [] });
    request.items[0].source = {
      ...request.items[0].source!,
      provisionLocator: "art-7::cl-5",
    };
    const resolved = await resolvePortableImport(
      tx({ c1: lawText }).client,
      request,
      [
        // An article with a single clause: the article rule and the clause rule cite the same chunk.
        {
          ...entry(
            "00000000-0000-4000-8000-000000000005",
            "src-article",
            "doc",
            "c1",
          ),
          title: "doc - art-7",
        },
        entry(
          "00000000-0000-4000-8000-000000000001",
          "src-clause",
          "doc",
          "c1",
        ),
      ],
    );
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.request.items[0].legalRuleId).toBe("src-clause");
  });
  it("sends a provision repeated word for word in another law to the document its sibling entries matched", async () => {
    const shared = "Khoản này lặp lại nguyên văn ở hai luật.";
    const request = portableRequest({ excludedItems: [] });
    const original = request.items[0];
    const repeated = {
      ...original,
      legalRuleId: "src-old-repeated",
      source: {
        provisionLocator: "art-1::cl-2",
        citations: [
          {
            documentId: oldRef.documentId,
            locator: "art-1::cl-2",
            normalizedContentSha256: normalizedLegalTextSha256(shared),
          },
        ],
      },
    };
    request.items.push(repeated);
    const resolved = await resolvePortableImport(
      tx({ c1: lawText, c5: shared, c6: shared }).client,
      request,
      [
        entry(
          "00000000-0000-4000-8000-000000000001",
          "src-new",
          "134-2025-qh15",
          "c1",
        ),
        entry(
          "00000000-0000-4000-8000-000000000005",
          "src-other-law",
          "116-2025-qh15",
          "c5",
          "art-1::cl-2",
        ),
        entry(
          "00000000-0000-4000-8000-000000000006",
          "src-same-law",
          "134-2025-qh15",
          "c6",
          "art-1::cl-2",
        ),
      ],
    );
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.request.items.map((item) => item.legalRuleId)).toEqual([
      "src-new",
      "src-same-law",
    ]);
  });
});

describe("legalTextFingerprints", () => {
  const matches = (authored: string, extracted: string) =>
    legalTextFingerprints(extracted).has(normalizedLegalTextSha256(authored));

  it("recognises the same wording through PDF extraction noise", () => {
    const authored =
      "a) Khi không bảo đảm một trong các điều kiện tại khoản 3.";
    // Words split by the extractor.
    expect(
      matches(
        authored,
        "a) Khi không b ảo đ ảm m ột trong các đi ều kiện tại khoản 3.",
      ),
    ).toBe(true);
    // A gazette page header with its page number after it, and with the page number before it.
    expect(
      matches(
        authored,
        "a) Khi không bảo đảm một CÔNG BÁO/Số 40/Ngày 22-01-2026 19 trong các điều kiện tại khoản 3.",
      ),
    ).toBe(true);
    expect(
      matches(
        authored,
        "a) Khi không bảo đảm một 60 CÔNG BÁO/Số 965 + 966/Ngày 24-7-2025 trong các điều kiện tại khoản 3.",
      ),
    ).toBe(true);
    // Form fill-in leaders and table pipes are layout, not wording.
    expect(
      matches(
        "Phạm vi thử nghiệm: Giới hạn: | BỘ TRƯỞNG |",
        "Phạm vi thử nghiệm: ........ Giới hạn: ………… BỘ TRƯỞNG",
      ),
    ).toBe(true);
  });

  it("still rejects any change of wording, number or punctuation", () => {
    const authored =
      "a) Khi không bảo đảm một trong các điều kiện tại khoản 3.";
    expect(
      matches(
        authored,
        "a) Khi không bảo đảm một trong các điều kiện tại khoản 4.",
      ),
    ).toBe(false);
    expect(
      matches(authored, "a) Khi không bảo đảm các điều kiện tại khoản 3."),
    ).toBe(false);
    expect(
      matches(
        authored,
        "a) Khi không bảo đảm một trong các điều kiện tại khoản 3;",
      ),
    ).toBe(false);
  });
});

describe("resolvePortableImport with PDF-split headings", () => {
  const clauseText = "1. Bên cung cấp phải giữ nguyên dấu máy đọc.";
  const ruleWith = (
    id: string,
    legalRuleId: string,
    title: string,
    citations: Array<{ chunkId: string; locator: string }>,
  ) => ({
    ...entry(
      id,
      legalRuleId,
      "doc",
      citations[0].chunkId,
      citations[0].locator,
    ),
    title,
    input: {
      ...entry(id, legalRuleId, "doc", citations[0].chunkId).input,
      citations: citations.map(({ chunkId, locator }) => ({
        chunkId,
        documentId: "doc",
        locator,
        contentSha256: `sha256:target-${chunkId}`,
        content: "",
      })),
    },
  });
  const clauseRequest = () => {
    const request = portableRequest({ excludedItems: [] });
    request.items[0].source = {
      provisionLocator: "art-7::cl-1",
      citations: [
        {
          documentId: oldRef.documentId,
          locator: "art-7::cl-1",
          normalizedContentSha256: normalizedLegalTextSha256(clauseText),
        },
      ],
    };
    return request;
  };
  const chunks = {
    h: "Điều 7. Dấu máy đọc",
    c1: "1. Bên cung c ấp phải giữ nguyên dấu máy đọc.",
    c2: "2. Khoản khác.",
  };

  it("accepts a rule that also cites its own article heading when nothing narrower exists", async () => {
    const resolved = await resolvePortableImport(
      tx(chunks).client,
      clauseRequest(),
      [
        ruleWith(
          "00000000-0000-4000-8000-000000000011",
          "src-article",
          "doc - art-7",
          [
            { chunkId: "h", locator: "art-7" },
            { chunkId: "c1", locator: "art-7::cl-1" },
          ],
        ),
      ],
    );
    expect(resolved.unmatched).toEqual([]);
    expect(resolved.request.items[0].legalRuleId).toBe("src-article");
  });

  it("prefers the rule citing exactly the authored provision over one that adds a heading", async () => {
    const resolved = await resolvePortableImport(
      tx(chunks).client,
      clauseRequest(),
      [
        ruleWith(
          "00000000-0000-4000-8000-000000000011",
          "src-article",
          "doc - art-7",
          [
            { chunkId: "h", locator: "art-7" },
            { chunkId: "c1", locator: "art-7::cl-1" },
          ],
        ),
        ruleWith(
          "00000000-0000-4000-8000-000000000012",
          "src-clause",
          "doc - art-7::cl-1",
          [{ chunkId: "c1", locator: "art-7::cl-1" }],
        ),
      ],
    );
    expect(resolved.request.items[0].legalRuleId).toBe("src-clause");
  });

  it("never binds a clause to a wider rule that also cites a sibling clause", async () => {
    const resolved = await resolvePortableImport(
      tx(chunks).client,
      clauseRequest(),
      [
        ruleWith(
          "00000000-0000-4000-8000-000000000011",
          "src-article",
          "doc - art-7",
          [
            { chunkId: "h", locator: "art-7" },
            { chunkId: "c1", locator: "art-7::cl-1" },
            { chunkId: "c2", locator: "art-7::cl-2" },
          ],
        ),
      ],
    );
    expect(resolved.request.items).toEqual([]);
    expect(resolved.unmatched).toEqual([
      {
        legalRuleId: "src-old",
        excluded: false,
        reason: UNMATCHED.NOT_IN_CATALOG,
      },
    ]);
  });
});
