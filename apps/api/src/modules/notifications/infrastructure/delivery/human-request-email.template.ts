import {
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
} from "@lcsp/contracts/shared";
import {
  loadMailAssetBuffer,
  renderMailTemplate,
} from "../../../../platform/mail/mail-template.renderer.js";
import type { MailAttachment } from "../../../../platform/mail/mail.service.js";

export const LCSP_EMAIL_LOGO_CID = "lcsp-logo-lockup";
const LCSP_EMAIL_LOGO_FILENAME = "lcsp-lockup-light.png";

/**
 * Business purpose: Build inline MIME attachments embedding the approved LCSP Figma logo lockup in notification emails.
 *
 * Business rules:
 * - Attaches the light-theme `lcsp-lockup-light.png` rasterized from the official Figma SVG lockup via Content-ID so email clients (including Gmail) render it without external CDN dependencies.
 *
 * Execution flow:
 * 1. Read the cached `lcsp-lockup-light.png` binary buffer from disk via `loadMailAssetBuffer`.
 * 2. Return a single inline attachment entry bound to `LCSP_EMAIL_LOGO_CID`.
 *
 * Failure cases:
 * - Missing PNG asset files propagate filesystem read errors so mispackaged deployments fail visibly.
 *
 * Side effects:
 * - Reads cached PNG asset into memory on first invocation.
 */
export function renderHumanRequestEmailAttachments(): MailAttachment[] {
  return [
    {
      filename: LCSP_EMAIL_LOGO_FILENAME,
      content: loadMailAssetBuffer(LCSP_EMAIL_LOGO_FILENAME),
      cid: LCSP_EMAIL_LOGO_CID,
      contentType: "image/png",
    },
  ];
}

export type HumanRequestEmailTemplateInput = {
  locale: string;
  assessmentName: string;
  assessmentLink: string;
  questionCount: number;
};

/**
 * Business purpose: Build a localized email subject notifying the assessment owner that HITL input is required.
 *
 * Business rules:
 * - Supports Vietnamese (`vi`) and English (`en`), defaulting to `vi` for unsupported locales.
 * - Includes only the safe assessment name and request count; never exposes internal reasoning or raw answers.
 *
 * Execution flow:
 * 1. Normalize locale with `resolveResponseLanguage`.
 * 2. Format the localized subject string.
 *
 * Failure cases:
 * - Empty assessment names fall back to `"Assessment"`.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function buildHumanRequestEmailSubject(
  locale: string,
  assessmentName: string,
  questionCount: number,
): string {
  const lang = resolveResponseLanguage(locale);
  const safeName = assessmentName.trim() || "Assessment";

  if (lang === RESPONSE_LANGUAGES.en) {
    return questionCount > 1
      ? `[LCSP] Input needed (${questionCount} questions) — ${safeName}`
      : `[LCSP] Input needed for assessment — ${safeName}`;
  }

  return questionCount > 1
    ? `[LCSP] Cần thêm thông tin (${questionCount} câu hỏi) — ${safeName}`
    : `[LCSP] Cần thêm thông tin cho assessment — ${safeName}`;
}

/**
 * Business purpose: Render localized plain-text email content for a Human-in-the-loop notification.
 *
 * Business rules:
 * - Includes only safe metadata (assessment name, outstanding question count, and trusted deep link).
 * - Never embeds raw customer answers, repository paths, credentials, or internal reasoning.
 *
 * Execution flow:
 * 1. Normalize locale (`en` or `vi`).
 * 2. Format localized plain-text paragraphs with the direct assessment deep link.
 *
 * Failure cases:
 * - Empty assessment names fall back to `"Assessment"`.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function renderHumanRequestEmailText(
  input: HumanRequestEmailTemplateInput,
): string {
  const lang = resolveResponseLanguage(input.locale);
  const safeName = input.assessmentName.trim() || "Assessment";

  if (lang === RESPONSE_LANGUAGES.en) {
    const outstandingLine =
      input.questionCount > 1
        ? `Outstanding requests awaiting your response: ${input.questionCount}`
        : "There is 1 open request awaiting your response.";
    return [
      "Hello,",
      "",
      `Your LCSP assessment "${safeName}" needs additional information before compliance evaluation can continue.`,
      outstandingLine,
      "",
      `Open the assessment directly to respond: ${input.assessmentLink}`,
      "",
      "You received this automated notification from Legal Compliance Support Platform (LCSP).",
    ].join("\n");
  }

  const outstandingLine =
    input.questionCount > 1
      ? `Số câu hỏi đang chờ bạn phản hồi: ${input.questionCount}`
      : "Hiện có 1 yêu cầu đang chờ bạn phản hồi.";

  return [
    "Xin chào,",
    "",
    `Assessment "${safeName}" trên LCSP đang cần bạn bổ sung thêm thông tin để tiếp tục quá trình đánh giá tuân thủ.`,
    outstandingLine,
    "",
    `Truy cập trực tiếp tại: ${input.assessmentLink}`,
    "",
    "Bạn nhận được email tự động này từ hệ thống Legal Compliance Support Platform (LCSP).",
  ].join("\n");
}

/**
 * Business purpose: Render localized HTML email content for a Human-in-the-loop notification.
 *
 * Business rules:
 * - Escapes every interpolated value through `renderMailTemplate`.
 * - Supports both Vietnamese (`vi`) and English (`en`) copy with LCSP branding and CTA button.
 *
 * Execution flow:
 * 1. Resolve language copy for `en` or `vi`.
 * 2. Render `human-request-email.html` with escaped placeholders.
 *
 * Failure cases:
 * - Missing template files propagate from `renderMailTemplate`.
 *
 * Side effects:
 * - Reads cached template file from disk via `renderMailTemplate`.
 */
export function renderHumanRequestEmailHtml(
  input: HumanRequestEmailTemplateInput,
): string {
  const lang = resolveResponseLanguage(input.locale);
  const safeName = input.assessmentName.trim() || "Assessment";
  const subject = buildHumanRequestEmailSubject(
    lang,
    safeName,
    input.questionCount,
  );

  if (lang === RESPONSE_LANGUAGES.en) {
    return renderMailTemplate("human-request-email.html", {
      lang: "en",
      subject,
      logoCid: LCSP_EMAIL_LOGO_CID,
      brandTag: "Human-in-the-loop",
      heading: "Your assessment needs additional information",
      intro:
        "Compliance evaluation has paused while waiting for your confirmation or additional details.",
      assessmentLabel: "Assessment",
      assessmentName: safeName,
      outstandingSummary:
        input.questionCount > 1
          ? `Outstanding requests awaiting your response: ${input.questionCount}`
          : "1 request is currently awaiting your response.",
      assessmentLink: input.assessmentLink,
      ctaLabel: "Respond now",
      footer:
        "LCSP Notification · Sent automatically when an assessment requires customer input.",
    });
  }

  return renderMailTemplate("human-request-email.html", {
    lang: "vi",
    subject,
    logoCid: LCSP_EMAIL_LOGO_CID,
    brandTag: "Human-in-the-loop",
    heading: "Assessment đang cần thêm thông tin từ bạn",
    intro:
      "Quá trình đánh giá tuân thủ đang tạm dừng để chờ bạn xác nhận hoặc bổ sung thêm thông tin.",
    assessmentLabel: "Assessment",
    assessmentName: safeName,
    outstandingSummary:
      input.questionCount > 1
        ? `Số yêu cầu đang chờ phản hồi: ${input.questionCount}`
        : "Hiện có 1 yêu cầu đang chờ bạn phản hồi.",
    assessmentLink: input.assessmentLink,
    ctaLabel: "Trả lời ngay",
    footer:
      "LCSP Notification · Email tự động được gửi khi assessment cần khách hàng bổ sung thông tin.",
  });
}
