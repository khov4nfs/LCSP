import { describe, expect, it } from "@jest/globals";
import { LEGAL_DISCOVERY_SOURCES } from "@lcsp/contracts/legal-discovery";

import {
  candidateKeyFor,
  candidateMatchKey,
  isCandidatePresentInLibrary,
  normalizeLegalDocumentNumber,
} from "./legal-document-number.js";

describe("normalizeLegalDocumentNumber", () => {
  it.each([
    ["428/2026/NĐ-CP", "428-2026-ND-CP"],
    ["428-2026-nd-cp", "428-2026-ND-CP"],
    ["134/2025/QH15", "134-2025-QH15"],
    ["33/2026/QĐ-TTg", "33-2026-QD-TTG"],
    ["2335/QD-TTG", "2335-QD-TTG"],
    ["120/2026/VBHN-ND-NHNN", "120-2026-VBHN-ND-NHNN"],
  ])("maps %s to %s", (raw, expected) => {
    expect(normalizeLegalDocumentNumber(raw)).toBe(expected);
  });

  it("treats a zero-padded number and the plain one as the same document", () => {
    expect(normalizeLegalDocumentNumber("05/2026/TT-BKHCN")).toBe(
      "5-2026-TT-BKHCN",
    );
    expect(normalizeLegalDocumentNumber("5/2026/TT-BKHCN")).toBe(
      "5-2026-TT-BKHCN",
    );
  });

  it.each(["Công văn", "", "   ", "428/2026", "NĐ-CP"])(
    "returns null for %p",
    (raw) => {
      expect(normalizeLegalDocumentNumber(raw)).toBeNull();
    },
  );
});

describe("candidateKeyFor", () => {
  it("uses the normalized number when it carries a year", () => {
    expect(
      candidateKeyFor({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        externalId: "472057",
        documentNumber: "428/2026/NĐ-CP",
        issuedDate: "2026-11-30",
      }),
    ).toBe("428-2026-ND-CP");
  });

  it("appends the issue year to a number that has none", () => {
    expect(
      candidateKeyFor({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        externalId: "1",
        documentNumber: "2335/QD-TTG",
        issuedDate: "2026-12-01",
      }),
    ).toBe("2335-QD-TTG@2026");
  });

  it("keeps a yearless number as is when no issue year is known", () => {
    expect(
      candidateKeyFor({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        externalId: "1",
        documentNumber: "2335/QD-TTG",
        issuedDate: null,
      }),
    ).toBe("2335-QD-TTG");
  });

  it("falls back to source and external id when no number can be read", () => {
    expect(
      candidateKeyFor({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        externalId: "472057",
        documentNumber: null,
        issuedDate: null,
      }),
    ).toBe("CONG_BAO:472057");
  });

  it("maps two spellings of one law from two sources to the same key", () => {
    const fromCongBao = candidateKeyFor({
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      externalId: "1",
      documentNumber: "134/2025/QH15",
      issuedDate: null,
    });
    const fromVbpl = candidateKeyFor({
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      externalId: "uuid",
      documentNumber: "134-2025-qh15",
      issuedDate: null,
    });
    expect(fromCongBao).toBe(fromVbpl);
  });
});

describe("candidateMatchKey", () => {
  it("drops the issue-year suffix and keeps source keys as they are", () => {
    expect(candidateMatchKey("2335-QD-TTG@2026")).toBe("2335-QD-TTG");
    expect(candidateMatchKey("428-2026-ND-CP")).toBe("428-2026-ND-CP");
    expect(candidateMatchKey("CONG_BAO:472057")).toBeNull();
  });
});

describe("isCandidatePresentInLibrary", () => {
  const candidate = {
    candidateKey: "428-2026-ND-CP",
    urls: [
      "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm",
    ],
  };
  const doc = (
    over: Partial<Record<"title" | "documentId" | "sourceUrl", string>>,
  ) => ({
    title: "Một văn bản khác",
    documentId: "mot-van-ban-khac",
    sourceUrl: "https://example.org/x.pdf",
    ...over,
  });

  it("finds a library document by the number in its title", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ title: "Nghị định số 428/2026/NĐ-CP về kinh doanh casino" }),
      ]),
    ).toBe(true);
  });

  it("finds a library document by the same source URL", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ sourceUrl: candidate.urls[0] }),
      ]),
    ).toBe(true);
  });

  it("finds a library document by the number inside its source URL slug", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({
          sourceUrl:
            "https://congbaocdn.chinhphu.vn/files/nghi-dinh-so-428-2026-nd-cp.pdf",
        }),
      ]),
    ).toBe(true);
  });

  it("finds a library document by the number inside its documentId slug", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ documentId: "nghi-dinh-so-428-2026-nd-cp-ve-kinh-doanh-casino" }),
      ]),
    ).toBe(true);
  });

  it("does not match a longer number that merely contains the digits", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ documentId: "nghi-dinh-so-1428-2026-nd-cp-ve-mot-viec-khac" }),
        doc({ title: "Nghị định số 1428/2026/NĐ-CP về một việc khác" }),
      ]),
    ).toBe(false);
  });

  it("does not hide a yearless number behind a library document of the same number from another year", () => {
    // Prime Minister decision numbers restart every year, so the number alone proves nothing.
    expect(
      isCandidatePresentInLibrary(
        { candidateKey: "127-QD-TTG@2026", urls: [] },
        [doc({ title: "Quyết định số 127/QĐ-TTg ban hành chương trình" })],
      ),
    ).toBe(false);
    expect(
      isCandidatePresentInLibrary(
        { candidateKey: "127-QD-TTG@2026", urls: [] },
        [doc({ documentId: "quyet-dinh-so-127-qd-ttg-ban-hanh" })],
      ),
    ).toBe(false);
  });

  it("still finds a yearless law by the exact source URL it was imported from", () => {
    const url =
      "https://congbao.chinhphu.vn/van-ban/quyet-dinh-so-127-qd-ttg-1.htm";
    expect(
      isCandidatePresentInLibrary(
        { candidateKey: "127-QD-TTG@2026", urls: [url] },
        [doc({ sourceUrl: url })],
      ),
    ).toBe(true);
  });

  it("does not count a number a library title merely cites", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({
          title:
            "Thông tư hướng dẫn Nghị định số 428/2026/NĐ-CP về kinh doanh casino",
        }),
        doc({
          title:
            "Luật sửa đổi, bổ sung một số điều của Nghị định số 428/2026/NĐ-CP",
        }),
      ]),
    ).toBe(false);
  });

  it("does not count a number a library slug merely cites", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ documentId: "thong-tu-huong-dan-nghi-dinh-so-428-2026-nd-cp" }),
        doc({
          sourceUrl:
            "https://congbao.chinhphu.vn/van-ban/thong-tu-huong-dan-nghi-dinh-so-428-2026-nd-cp-99.htm",
        }),
      ]),
    ).toBe(false);
  });

  it("counts a consolidated text of the same law as the law", () => {
    expect(
      isCandidatePresentInLibrary(candidate, [
        doc({ title: "Văn bản hợp nhất Nghị định số 428/2026/NĐ-CP" }),
      ]),
    ).toBe(true);
  });

  it("treats a zero-padded number in a slug as the same number", () => {
    expect(
      isCandidatePresentInLibrary(
        { candidateKey: "5-2026-TT-BKHCN", urls: [] },
        [doc({ documentId: "thong-tu-so-05-2026-tt-bkhcn-ve-do-luong" })],
      ),
    ).toBe(true);
  });

  it("never matches a candidate without a number by number alone", () => {
    expect(
      isCandidatePresentInLibrary(
        { candidateKey: "CONG_BAO:472057", urls: [] },
        [doc({ title: "Nghị định số 428/2026/NĐ-CP" })],
      ),
    ).toBe(false);
  });
});
