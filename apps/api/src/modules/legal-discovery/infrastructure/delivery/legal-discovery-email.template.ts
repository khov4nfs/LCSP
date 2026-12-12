import { LEGAL_DISCOVERY_SOURCES } from "@lcsp/contracts/legal-discovery";
import type { LegalDiscoverySource } from "@lcsp/contracts/legal-discovery";
import {
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
} from "@lcsp/contracts/shared";

import { renderMailTemplate } from "../../../../platform/mail/mail-template.renderer.js";
import { LCSP_EMAIL_LOGO_CID } from "../../../notifications/infrastructure/delivery/human-request-email.template.js";

export { renderHumanRequestEmailAttachments as renderLegalDiscoveryEmailAttachments } from "../../../notifications/infrastructure/delivery/human-request-email.template.js";

/** The email lists at most this many laws; the subject and the "and N more" line still carry the true count. */
export const LEGAL_DISCOVERY_EMAIL_MAX_LAWS = 10;

const LAWS_SENTINEL = "@@LCSP_LAWS@@";

export type LegalDiscoveryEmailLaw = {
  documentNumber: string | null;
  title: string;
  documentType: string | null;
  source: LegalDiscoverySource;
  effectiveDate: string | null;
};

export type LegalDiscoveryEmailInput = {
  locale: string;
  totalCount: number;
  laws: readonly LegalDiscoveryEmailLaw[];
  reviewLink: string;
};

type Copy = {
  lang: "en" | "vi";
  subject: (count: number) => string;
  heading: string;
  intro: string;
  countSummary: (count: number) => string;
  more: (count: number) => string;
  cta: string;
  footer: string;
  effectiveFrom: string;
  sources: Record<LegalDiscoverySource, string>;
  greeting: string;
  openLine: string;
  signoff: string;
};

const COPY: Record<"en" | "vi", Copy> = {
  en: {
    lang: "en",
    subject: (n) =>
      `[LCSP] ${n} new legal ${n === 1 ? "document" : "documents"} to review`,
    heading: "New legal documents are waiting for your review",
    intro:
      "Automated discovery found newly published documents from the official sources. Nothing has been added to the legal library yet.",
    countSummary: (n) =>
      n === 1 ? "1 new document to review" : `${n} new documents to review`,
    more: (n) => `and ${n} more`,
    cta: "Review candidates",
    footer:
      "LCSP Notification · Sent automatically to administrators when legal discovery finds new documents.",
    effectiveFrom: "effective",
    sources: {
      [LEGAL_DISCOVERY_SOURCES.congBao]: "Official Gazette",
      [LEGAL_DISCOVERY_SOURCES.vbpl]: "VBPL",
    },
    greeting: "Hello,",
    openLine: "Review them here:",
    signoff:
      "You received this automated notification from Legal Compliance Support Platform (LCSP).",
  },
  vi: {
    lang: "vi",
    subject: (n) => `[LCSP] Có ${n} văn bản pháp luật mới cần xem xét`,
    heading: "Có văn bản pháp luật mới đang chờ bạn xem xét",
    intro:
      "Hệ thống tự động đã tìm thấy văn bản mới ban hành từ các nguồn chính thức. Chưa có văn bản nào được thêm vào thư viện pháp luật.",
    countSummary: (n) => `${n} văn bản mới cần xem xét`,
    more: (n) => `và ${n} văn bản khác`,
    cta: "Xem danh sách",
    footer:
      "Thông báo LCSP · Gửi tự động cho quản trị viên khi hệ thống tìm thấy văn bản pháp luật mới.",
    effectiveFrom: "hiệu lực",
    sources: {
      [LEGAL_DISCOVERY_SOURCES.congBao]: "Công báo",
      [LEGAL_DISCOVERY_SOURCES.vbpl]: "VBPL",
    },
    greeting: "Xin chào,",
    openLine: "Xem danh sách tại:",
    signoff:
      "Bạn nhận được email tự động này từ hệ thống Legal Compliance Support Platform (LCSP).",
  },
};

function copyFor(locale: string): Copy {
  return resolveResponseLanguage(locale) === RESPONSE_LANGUAGES.en
    ? COPY.en
    : COPY.vi;
}

function lawMeta(law: LegalDiscoveryEmailLaw, copy: Copy): string {
  return [
    law.documentNumber,
    law.documentType,
    copy.sources[law.source],
    law.effectiveDate ? `${copy.effectiveFrom} ${law.effectiveDate}` : null,
  ]
    .filter((part): part is string => Boolean(part))
    .join(" · ");
}

function hiddenCount(input: LegalDiscoveryEmailInput): number {
  return Math.max(0, input.totalCount - input.laws.length);
}

/**
 * Business purpose: Tell an administrator in one line how many new legal documents await review.
 *
 * Business rules:
 * - Supports Vietnamese and English, defaulting to Vietnamese for any other locale.
 * - The count is the true number found in the run, never the shortened list length.
 *
 * Execution flow:
 * 1. Resolve the language copy.
 * 2. Format the subject with the count.
 *
 * Failure cases:
 * - None; unsupported locales fall back to Vietnamese.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function buildLegalDiscoveryEmailSubject(
  locale: string,
  totalCount: number,
): string {
  return copyFor(locale).subject(totalCount);
}

/**
 * Business purpose: Render the plain-text email that lists the newly found legal documents for review.
 *
 * Business rules:
 * - Lists only the documents passed in (already capped by the caller) and adds an "and N more" line for the rest.
 * - Carries only public legal metadata and the trusted review link; no user data.
 *
 * Execution flow:
 * 1. Resolve the language copy.
 * 2. Write one line per document, then the "more" line when the list was shortened, then the link.
 *
 * Failure cases:
 * - None; an empty list renders only the summary and link.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function renderLegalDiscoveryEmailText(
  input: LegalDiscoveryEmailInput,
): string {
  const copy = copyFor(input.locale);
  const hidden = hiddenCount(input);
  return [
    copy.greeting,
    "",
    copy.intro,
    copy.countSummary(input.totalCount),
    "",
    ...input.laws.map((law) => `- ${law.title} (${lawMeta(law, copy)})`),
    ...(hidden > 0 ? [`- ${copy.more(hidden)}`] : []),
    "",
    `${copy.openLine} ${input.reviewLink}`,
    "",
    copy.signoff,
  ].join("\n");
}

/**
 * Business purpose: Render the branded HTML email that lists the newly found legal documents for review.
 *
 * Business rules:
 * - Every interpolated value, including law titles from public sources, is HTML-escaped; document text can never inject markup.
 * - Uses the approved LCSP logo lockup through the shared inline attachment.
 *
 * Execution flow:
 * 1. Render one escaped row per document from the row template.
 * 2. Render the outer template with a sentinel where the rows go, then swap the sentinel for the finished rows so they are not escaped twice.
 *
 * Failure cases:
 * - Missing template files propagate from `renderMailTemplate`.
 *
 * Side effects:
 * - Reads cached template files from disk.
 */
export function renderLegalDiscoveryEmailHtml(
  input: LegalDiscoveryEmailInput,
): string {
  const copy = copyFor(input.locale);
  const hidden = hiddenCount(input);
  const rows = input.laws
    .map((law) =>
      renderMailTemplate("legal-discovery-email-row.html", {
        title: law.title,
        meta: lawMeta(law, copy),
      }),
    )
    .join("");
  const outer = renderMailTemplate("legal-discovery-email.html", {
    lang: copy.lang,
    subject: copy.subject(input.totalCount),
    logoCid: LCSP_EMAIL_LOGO_CID,
    brandTag: "Legal discovery",
    heading: copy.heading,
    intro: copy.intro,
    countSummary: copy.countSummary(input.totalCount),
    lawsHtml: LAWS_SENTINEL,
    moreLine: hidden > 0 ? copy.more(hidden) : "",
    reviewLink: input.reviewLink,
    ctaLabel: copy.cta,
    footer: copy.footer,
  });
  return outer.replace(LAWS_SENTINEL, () => rows);
}
