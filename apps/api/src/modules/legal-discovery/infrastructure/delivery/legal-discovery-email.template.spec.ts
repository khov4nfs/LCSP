import { describe, expect, it } from "@jest/globals";
import { LEGAL_DISCOVERY_SOURCES } from "@lcsp/contracts/legal-discovery";

import {
  LEGAL_DISCOVERY_EMAIL_MAX_LAWS,
  buildLegalDiscoveryEmailSubject,
  renderLegalDiscoveryEmailHtml,
  renderLegalDiscoveryEmailText,
  type LegalDiscoveryEmailInput,
  type LegalDiscoveryEmailLaw,
} from "./legal-discovery-email.template.js";

const law = (
  over: Partial<LegalDiscoveryEmailLaw> = {},
): LegalDiscoveryEmailLaw => ({
  documentNumber: "134/2025/QH15",
  title: "Luật Trí tuệ nhân tạo",
  documentType: "Luật",
  source: LEGAL_DISCOVERY_SOURCES.vbpl,
  effectiveDate: "2026-03-01",
  ...over,
});

const input = (
  over: Partial<LegalDiscoveryEmailInput> = {},
): LegalDiscoveryEmailInput => ({
  locale: "vi",
  totalCount: 1,
  laws: [law()],
  reviewLink: "https://app.example.test/admin/legal-discovery",
  ...over,
});

describe("legal discovery email template", () => {
  it("caps the listed laws at ten", () => {
    expect(LEGAL_DISCOVERY_EMAIL_MAX_LAWS).toBe(10);
  });

  it("states the true count in the vi subject", () => {
    expect(buildLegalDiscoveryEmailSubject("vi", 1)).toBe(
      "[LCSP] Có 1 văn bản pháp luật mới cần xem xét",
    );
    expect(buildLegalDiscoveryEmailSubject("vi", 12)).toBe(
      "[LCSP] Có 12 văn bản pháp luật mới cần xem xét",
    );
  });

  it("states the true count in the en subject", () => {
    expect(buildLegalDiscoveryEmailSubject("en", 12)).toBe(
      "[LCSP] 12 new legal documents to review",
    );
    expect(buildLegalDiscoveryEmailSubject("en", 1)).toBe(
      "[LCSP] 1 new legal document to review",
    );
  });

  it("falls back to vi for an unknown locale", () => {
    expect(buildLegalDiscoveryEmailSubject("fr", 2)).toBe(
      buildLegalDiscoveryEmailSubject("vi", 2),
    );
  });

  it("puts the review link and the law in both bodies", () => {
    const i = input();
    for (const body of [
      renderLegalDiscoveryEmailText(i),
      renderLegalDiscoveryEmailHtml(i),
    ]) {
      expect(body).toContain(i.reviewLink);
      expect(body).toContain("Luật Trí tuệ nhân tạo");
      expect(body).toContain("134/2025/QH15");
    }
  });

  it("adds an 'and N more' line when the list is truncated", () => {
    const laws = Array.from({ length: 10 }, (_, n) =>
      law({ title: `Luật ${n}` }),
    );
    const en = input({ locale: "en", totalCount: 200, laws });
    const vi = input({ locale: "vi", totalCount: 200, laws });
    expect(renderLegalDiscoveryEmailText(en)).toContain("and 190 more");
    expect(renderLegalDiscoveryEmailHtml(en)).toContain("and 190 more");
    expect(renderLegalDiscoveryEmailText(vi)).toContain("và 190 văn bản khác");
    expect(renderLegalDiscoveryEmailHtml(vi)).toContain("và 190 văn bản khác");
  });

  it("adds no 'more' line when everything is listed", () => {
    expect(
      renderLegalDiscoveryEmailText(input({ locale: "en" })),
    ).not.toContain("more");
  });

  it("escapes hostile titles in the HTML body", () => {
    const html = renderLegalDiscoveryEmailHtml(
      input({ laws: [law({ title: "<script>x</script> {{subject}}" })] }),
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    // A placeholder typed into a title is shown literally, never expanded into the document title.
    expect(html).toContain(
      `<title>${buildLegalDiscoveryEmailSubject("vi", 1)}</title>`,
    );
  });
});
