import { readFileSync } from "node:fs";

import { describe, expect, it } from "@jest/globals";
import { LEGAL_SOURCE_CHUNK_STATUSES as Status } from "@lcsp/contracts/legal-source";

import {
  extractDocumentCommencement,
  projectDocumentEffectStatus,
  UNSTATED_DOCUMENT_EFFECT_STATUS,
} from "./legal-source-document-commencement.js";

describe("extractDocumentCommencement", () => {
  const decisionHeader = [
    "Số: 1671/QĐ-TTg",
    "Hà Nội, ngày 28 tháng 8 năm 2026",
    "QUYẾT ĐỊNH",
    "Phê duyệt Chiến lược quốc gia về trí tuệ nhân tạo",
  ];
  const signingClause =
    "Quyết định này có hiệu lực thi hành kể từ ngày ký ban hành.";

  // Guard the reported CodeQL finding directly because line normalization hides
  // the redundant whitespace quantifiers from tests of extraction behavior.
  it("bounds whitespace in the article heading pattern", () => {
    const source = readFileSync(
      new URL("./legal-source-document-commencement.ts", import.meta.url),
      "utf8",
    );
    const pattern = /^const ARTICLE = (.+);$/m.exec(source)?.[1];
    expect(pattern).toBeDefined();
    expect(pattern).not.toMatch(/\\s[+*]/u);
  });

  // OCR and Markdown headings can contain tabs, which normalize before matching.
  it.each([
    "##\tĐiều\t10a\t:\tHiệu lực thi hành",
    "Điều 10a.Hiệu lực thi hành",
  ])(
    "recognizes a normalized article heading with a numbered suffix (%s)",
    (heading) => {
      const clause = "Luật này có hiệu lực từ ngày 01/01/2030.";
      expect(
        extractDocumentCommencement([`${heading}\n${clause}`], []),
      ).toMatchObject({ article: "10a", date: "2030-01-01", excerpt: clause });
    },
  );

  // Publication signatures and cited dates must never substitute for the decision's own masthead.
  it("uses the decision masthead when its commencement clause refers to the signing date", () => {
    expect(
      extractDocumentCommencement(
        [
          decisionHeader.join("\n"),
          `Điều 3. Điều khoản thi hành\n1. ${signingClause}\n2. Quyết định này thay thế Quyết định số 127/QĐ-TTg ngày 26 tháng 01 năm 2021.`,
        ],
        [],
      ),
    ).toMatchObject({
      date: "2026-08-28",
      pageStart: 2,
      excerpt: signingClause,
      signingDateSource: { page: 1, excerpt: decisionHeader[1] },
    });
  });

  it.each([
    ["missing date", ["Số: 1671/QĐ-TTg", "QUYẾT ĐỊNH"]],
    [
      "multiple dates",
      [
        ...decisionHeader.slice(0, 2),
        "Hà Nội, ngày 29 tháng 8 năm 2026",
        "QUYẾT ĐỊNH",
      ],
    ],
    ["no decision number", decisionHeader.slice(1)],
    [
      "date after the title",
      [decisionHeader[0], decisionHeader[2], decisionHeader[1]],
    ],
  ])("leaves signing date unset with %s in the masthead", (_label, header) => {
    expect(
      extractDocumentCommencement(
        [
          `${header.join("\n")}\nĐiều 3. Điều khoản thi hành\n1. ${signingClause}`,
        ],
        [],
      ),
    ).toBeUndefined();
  });

  // A code identifies itself as “Bộ luật này” in its commencement clause.
  it("recognizes the date stated by a code about its own commencement", () => {
    const clause =
      "Bộ luật này có hiệu lực thi hành từ ngày 01 tháng 01 năm 2030.";
    expect(
      extractDocumentCommencement(
        [`Điều 10. Hiệu lực thi hành\n${clause}`],
        [],
      ),
    ).toMatchObject({ date: "2030-01-01", excerpt: clause });
  });

  // A duty described in a separate clause does not qualify the commencement sentence.
  it("recognizes an article that combines commencement and implementation duties", () => {
    expect(
      extractDocumentCommencement(
        [
          "Điều 3. Hiệu lực và trách nhiệm thi hành\n1. Quyết định này có hiệu lực thi hành từ ngày 15 tháng 8 năm 2026.\n2. Các cơ quan phải thực hiện nhiệm vụ, trừ công việc ở phụ lục.",
        ],
        [],
      )?.date,
    ).toBe("2026-08-15");
  });

  // Retained pages remain the citation when a page break splits the operative sentence.
  it("recovers a date across pages and ignores the dates of the cited law and appendix", () => {
    expect(
      extractDocumentCommencement(
        [
          "Căn cứ Luật ngày 01 tháng 01 năm 2020;\nĐiều 12. Hiệu lực thi hành\n1. Thông tư này có hiệu lực kể từ ngày 29",
          "tháng 02 năm 2028.\nPHỤ LỤC I\nĐiều 1. Hiệu lực thi hành",
          "Thông tư này có hiệu lực từ ngày 01/01/2030.",
        ],
        [],
      ),
    ).toEqual({
      date: "2028-02-29",
      article: "12",
      pageStart: 1,
      pageEnd: 2,
      locator: null,
      excerpt: "Thông tư này có hiệu lực kể từ ngày 29 tháng 02 năm 2028.",
    });
  });

  it("extracts the primary instrument effective date even when specific articles take effect earlier (02-71-2025-QH15)", () => {
    expect(
      extractDocumentCommencement(
        [
          "Điều 50. Hiệu lực thi hành\n1. Luật này có hiệu lực thi hành từ ngày 01 tháng 01 năm 2026, trừ trường hợp quy định tại khoản 2 Điều này.\n2. Các điều 11, 28 và 29 của Luật này có hiệu lực thi hành từ ngày 01 tháng 7 năm 2025.",
        ],
        [],
      ),
    ).toMatchObject({
      article: "50",
      date: "2026-01-01",
    });
  });

  // Plausible dates cannot become authority unless the entire document starts on that day.
  it.each([
    ["invalid calendar date", "Luật này có hiệu lực từ ngày 31/02/2028."],
    ["start relative to signature", "Luật này có hiệu lực kể từ ngày ký."],
    [
      "another instrument",
      "Luật số 01/2020/QH14 có hiệu lực từ ngày 01/01/2028.",
    ],
    [
      "two instrument starts",
      "Luật này có hiệu lực từ ngày 01/01/2028. Luật này có hiệu lực từ ngày 01/06/2028.",
    ],
    [
      "conditional candidate",
      "Nếu đáp ứng Điều 8, Luật này có hiệu lực từ ngày 01/01/2028.",
    ],
  ])("leaves the date unset for %s", (_label, text) => {
    expect(
      extractDocumentCommencement([`Điều 10. Hiệu lực thi hành\n${text}`], []),
    ).toBeUndefined();
  });

  it.each([
    [
      "explicit inline exception",
      "Luật này có hiệu lực từ ngày 01/01/2028, trừ Điều 8.",
    ],
    [
      "separately stated article exception",
      "Luật này có hiệu lực từ ngày 01/01/2028. Riêng Điều 8 áp dụng từ ngày 01/06/2028.",
    ],
    [
      "article-specific earlier/later start",
      "Luật này có hiệu lực từ ngày 01/01/2028. Điều 8 có hiệu lực từ ngày 01/06/2028.",
    ],
  ])("retains the primary instrument effective date despite %s", (_label, text) => {
    expect(
      extractDocumentCommencement([`Điều 10. Hiệu lực thi hành\n${text}`], [])
        ?.date,
    ).toBe("2028-01-01");
  });
});

describe("projectDocumentEffectStatus", () => {
  const commencement = new Date("2028-01-01T00:00:00Z");

  // The date-based default takes effect at Vietnamese midnight, provided no review overrides it.
  it("uses the Vietnamese calendar and preserves an explicit status", () => {
    const before = new Date("2027-12-31T16:59:59Z");
    const atStart = new Date("2027-12-31T17:00:00Z");
    expect(
      projectDocumentEffectStatus(
        UNSTATED_DOCUMENT_EFFECT_STATUS,
        commencement,
        false,
        before,
      ),
    ).toBe(Status.FUTURE);
    expect(
      projectDocumentEffectStatus(
        UNSTATED_DOCUMENT_EFFECT_STATUS,
        commencement,
        false,
        atStart,
      ),
    ).toBe(Status.EFFECTIVE);
    expect(
      projectDocumentEffectStatus(Status.REPEALED, commencement, true, before),
    ).toBe(Status.REPEALED);
    expect(
      projectDocumentEffectStatus(Status.UNKNOWN, commencement, true, before),
    ).toBe(Status.UNKNOWN);
  });
});
