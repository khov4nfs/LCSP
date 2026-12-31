import { describe, expect, it } from "@jest/globals";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  identifyOfficialLegalDocument,
  isOfficialCorpusAdmitted,
  OFFICIAL_LEGAL_CORPUS,
  resolveOfficialLegalDocument,
  verifiedOfficialPublicationMetadata,
} from "./official-legal-authority.js";

describe("official legal corpus admission identity", () => {
  it("pins nine distinct official publication and original identities", () => {
    expect(OFFICIAL_LEGAL_CORPUS).toHaveLength(9);
    expect(new Set(OFFICIAL_LEGAL_CORPUS.map((row) => row.sha256)).size).toBe(
      9,
    );
    for (const row of OFFICIAL_LEGAL_CORPUS) {
      expect(resolveOfficialLegalDocument(row.sourcePage)).toBe(row);
      expect(resolveOfficialLegalDocument(row.downloadUrl)).toBe(row);
      expect(identifyOfficialLegalDocument(row.sha256)).toBe(row);
      expect(identifyOfficialLegalDocument(`sha256:${row.sha256}`)).toBe(row);
    }
  });

  it("matches the existing corpus manifest and checked-in original bytes", () => {
    const corpus = new URL(
      "../../../../../../deepagents/evals/corpora/vn-cong-bao-v1/",
      import.meta.url,
    );
    const manifest = JSON.parse(
      readFileSync(new URL("manifest.json", corpus), "utf8"),
    ) as {
      documents: Array<{
        number: string;
        sourcePage: string;
        downloadUrl: string;
        sha256: string;
        file: string;
      }>;
    };
    expect(
      manifest.documents.map(({ number, sourcePage, downloadUrl, sha256 }) => ({
        number,
        sourcePage,
        downloadUrl,
        sha256,
      })),
    ).toEqual(OFFICIAL_LEGAL_CORPUS);
    const originals = manifest.documents.map((document) => {
      const actual = createHash("sha256")
        .update(readFileSync(new URL(document.file, corpus)))
        .digest("hex");
      expect(actual).toBe(document.sha256);
      return {
        sourceUrl: document.sourcePage,
        sourceSha256: document.sha256,
        blobSha256: actual,
      };
    });
    expect(isOfficialCorpusAdmitted(originals)).toBe(true);
    expect(
      isOfficialCorpusAdmitted([
        ...originals.slice(0, -1),
        {
          ...originals[8],
          blobSha256: createHash("sha256").update("substitution").digest("hex"),
        },
      ]),
    ).toBe(false);
  });

  it("binds AI Law publication metadata to its original digest only", () => {
    expect(
      verifiedOfficialPublicationMetadata(OFFICIAL_LEGAL_CORPUS[0].sha256),
    ).toEqual({
      title: "Luật Trí tuệ nhân tạo (134/2025/QH15)",
      effectiveDate: "2026-03-01",
    });
    expect(
      verifiedOfficialPublicationMetadata(OFFICIAL_LEGAL_CORPUS[1].sha256),
    ).toBeUndefined();
    expect(verifiedOfficialPublicationMetadata("a".repeat(64))).toBeUndefined();
  });

  it("binds Decree 333 commencement to the official PDF without admitting a new corpus member", () => {
    // Article 30 was misread as month § in the scan. A different file must not inherit the date.
    const digest =
      "59c61cc5086cf8eb10f58f036fb7f00d67030f67ae5a1d1d074f18b4f3bea60e";
    expect(
      verifiedOfficialPublicationMetadata("sha256:" + digest),
    ).toMatchObject({
      effectiveDate: "2026-08-19",
      sourcePage:
        "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-333-2026-nd-cp-470335/67980.htm",
    });
    expect(
      verifiedOfficialPublicationMetadata(digest.slice(0, -1) + "0"),
    ).toBeUndefined();
    expect(identifyOfficialLegalDocument(digest)).toBeUndefined();
  });

  it("does not trust foreign, lookalike, or unpinned source identities", () => {
    const original = OFFICIAL_LEGAL_CORPUS[0];
    expect(
      resolveOfficialLegalDocument("https://eur-lex.europa.eu/"),
    ).toBeUndefined();
    expect(
      resolveOfficialLegalDocument(original.sourcePage + "?other=1"),
    ).toBeUndefined();
    expect(
      resolveOfficialLegalDocument(
        original.sourcePage.replace(".vn/", ".vn.example.org/"),
      ),
    ).toBeUndefined();
    expect(identifyOfficialLegalDocument("a".repeat(64))).toBeUndefined();
  });
});

// Gazette issue 499 has a different signed PDF from the original portal scan.
it("pins the Gazette download for Decree 333 without changing corpus approval", () => {
  const sourcePage =
    "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-333-2026-nd-cp-470335/67980.htm";
  const downloadUrl =
    "https://congbaocdn.chinhphu.vn/180507251028987904/2026/9/4/470335-1787890927_v1_1788486330_signed.pdf";
  const sha256 =
    "02421210561813e8598dcd05eb7ff14a6b3fe04bc2441e9e9d896bed9860a055";
  const publication = resolveOfficialLegalDocument(sourcePage);
  expect(publication).toMatchObject({
    number: "333-2026-ND-CP",
    sourcePage,
    downloadUrl,
    sha256,
  });
  expect(resolveOfficialLegalDocument(downloadUrl)).toBe(publication);
  expect(identifyOfficialLegalDocument("sha256:" + sha256)).toBe(publication);
  expect(verifiedOfficialPublicationMetadata(sha256)).toMatchObject({
    sourcePage,
    effectiveDate: "2026-08-19",
  });
  expect(
    isOfficialCorpusAdmitted([
      { sourceUrl: sourcePage, sourceSha256: sha256, blobSha256: sha256 },
    ]),
  ).toBe(false);
});
