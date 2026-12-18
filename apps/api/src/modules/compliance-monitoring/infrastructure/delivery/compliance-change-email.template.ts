import {
  COMPLIANCE_CHANGE_EMAIL_TYPES,
  COMPLIANCE_PAUSE_EMAIL_REASONS,
  type ComplianceChangeEmailOutboxPayload,
  type CompliancePauseEmailReason,
} from "@lcsp/contracts/compliance-monitoring";
import {
  RESPONSE_LANGUAGES,
  resolveResponseLanguage,
} from "@lcsp/contracts/shared";

import { renderMailTemplate } from "../../../../platform/mail/mail-template.renderer.js";
import { LCSP_EMAIL_LOGO_CID } from "../../../notifications/infrastructure/delivery/human-request-email.template.js";
import {
  COMPLIANCE_CHANGE_EMAIL_COMMIT_LENGTH,
  COMPLIANCE_CHANGE_EMAIL_MAX_LEGAL_ROWS,
} from "../../config/compliance-change-email.config.js";

export { renderHumanRequestEmailAttachments as renderComplianceChangeEmailAttachments } from "../../../notifications/infrastructure/delivery/human-request-email.template.js";

const DETAILS_SENTINEL = "@@LCSP_DETAILS@@";

export type ComplianceChangeEmailInput = {
  locale: string;
  payload: ComplianceChangeEmailOutboxPayload;
  reviewLink: string;
};

type Copy = {
  lang: "en" | "vi";
  brandTag: string;
  changeSubject: (repositoryName: string | null) => string;
  changeHeading: string;
  changeIntro: string;
  planFailed: (code: string) => string;
  repository: string;
  previousCommit: string;
  newCommit: string;
  potentiallyAffected: string;
  unchangedCandidates: string;
  legalHeading: string;
  effectiveFrom: string;
  affectedRules: (count: number) => string;
  moreLegal: (count: number) => string;
  changeAction: string;
  changeCta: string;
  pausedSubject: string;
  pausedHeading: string;
  pausedReasonLabel: string;
  pausedReasons: Record<CompliancePauseEmailReason, string>;
  pausedAction: string;
  pausedCta: string;
  footer: string;
  greeting: string;
  openLine: string;
  signoff: string;
};

const COPY: Record<"en" | "vi", Copy> = {
  en: {
    lang: "en",
    brandTag: "Compliance monitoring",
    changeSubject: (name) =>
      name
        ? `[LCSP] Compliance update detected: ${name}`
        : "[LCSP] Compliance update detected",
    changeHeading: "Compliance update detected",
    changeIntro:
      "Continuous monitoring found a change that may affect your assessment. The counts below are candidates, not a final result; nothing is reassessed without your approval unless you enabled automatic reassessment.",
    planFailed: (code) =>
      `The reassessment plan could not be built (${code}). A review is required.`,
    repository: "Repository",
    previousCommit: "Previous commit",
    newCommit: "New commit",
    potentiallyAffected: "Potentially affected rules",
    unchangedCandidates: "Unchanged candidates",
    legalHeading: "Legal changes",
    effectiveFrom: "effective",
    affectedRules: (n) => `${n} affected ${n === 1 ? "rule" : "rules"}`,
    moreLegal: (n) => `and ${n} more`,
    changeAction: "Action",
    changeCta: "Review reassessment plan",
    pausedSubject: "[LCSP] Compliance monitoring paused",
    pausedHeading: "Compliance monitoring was paused",
    pausedReasonLabel: "Reason",
    pausedReasons: {
      [COMPLIANCE_PAUSE_EMAIL_REASONS.REPOSITORY_ACCESS_LOST]:
        "LCSP can no longer read the monitored repository. Reconnect it and resume monitoring.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.BRANCH_DELETED]:
        "The monitored branch no longer exists. Update the monitor and resume monitoring.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.BUDGET_EXHAUSTED]:
        "The monthly reassessment budget of the monitor was reached. Raise the budget or approve changes manually, then resume monitoring.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.CIRCUIT_OPEN]:
        "Monitoring stopped after repeated failures. Check the repository and resume monitoring.",
    },
    pausedAction: "Review monitor settings and resume monitoring",
    pausedCta: "Open monitor",
    footer:
      "LCSP Notification · Sent automatically to the owner of a monitored assessment.",
    greeting: "Hello,",
    openLine: "Open it here:",
    signoff:
      "You received this automated notification from Legal Compliance Support Platform (LCSP).",
  },
  vi: {
    lang: "vi",
    brandTag: "Giám sát tuân thủ",
    changeSubject: (name) =>
      name
        ? `[LCSP] Phát hiện cập nhật tuân thủ: ${name}`
        : "[LCSP] Phát hiện cập nhật tuân thủ",
    changeHeading: "Phát hiện cập nhật tuân thủ",
    changeIntro:
      "Hệ thống giám sát liên tục phát hiện một thay đổi có thể ảnh hưởng đến đánh giá của bạn. Các con số dưới đây chỉ là ứng viên, chưa phải kết quả cuối cùng; hệ thống không đánh giá lại nếu bạn chưa phê duyệt, trừ khi bạn đã bật đánh giá lại tự động.",
    planFailed: (code) =>
      `Không thể lập kế hoạch đánh giá lại (${code}). Cần bạn xem xét.`,
    repository: "Kho mã nguồn",
    previousCommit: "Commit trước",
    newCommit: "Commit mới",
    potentiallyAffected: "Số quy tắc có thể bị ảnh hưởng",
    unchangedCandidates: "Số quy tắc ứng viên không thay đổi",
    legalHeading: "Thay đổi pháp lý",
    effectiveFrom: "hiệu lực",
    affectedRules: (n) => `${n} quy tắc bị ảnh hưởng`,
    moreLegal: (n) => `và ${n} mục khác`,
    changeAction: "Hành động",
    changeCta: "Xem kế hoạch đánh giá lại",
    pausedSubject: "[LCSP] Giám sát tuân thủ đã tạm dừng",
    pausedHeading: "Giám sát tuân thủ đã tạm dừng",
    pausedReasonLabel: "Lý do",
    pausedReasons: {
      [COMPLIANCE_PAUSE_EMAIL_REASONS.REPOSITORY_ACCESS_LOST]:
        "LCSP không còn đọc được kho mã nguồn đang giám sát. Hãy kết nối lại và tiếp tục giám sát.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.BRANCH_DELETED]:
        "Nhánh đang giám sát không còn tồn tại. Hãy cập nhật cấu hình giám sát và tiếp tục.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.BUDGET_EXHAUSTED]:
        "Đã đạt ngân sách đánh giá lại hằng tháng của bộ giám sát. Hãy tăng ngân sách hoặc phê duyệt thủ công, sau đó tiếp tục giám sát.",
      [COMPLIANCE_PAUSE_EMAIL_REASONS.CIRCUIT_OPEN]:
        "Giám sát dừng sau nhiều lần lỗi liên tiếp. Hãy kiểm tra kho mã nguồn và tiếp tục giám sát.",
    },
    pausedAction: "Xem cấu hình giám sát và tiếp tục giám sát",
    pausedCta: "Mở bộ giám sát",
    footer:
      "Thông báo LCSP · Gửi tự động cho chủ sở hữu của đánh giá đang được giám sát.",
    greeting: "Xin chào,",
    openLine: "Mở tại:",
    signoff:
      "Bạn nhận được email tự động này từ hệ thống Legal Compliance Support Platform (LCSP).",
  },
};

function copyFor(locale: string): Copy {
  return resolveResponseLanguage(locale) === RESPONSE_LANGUAGES.en
    ? COPY.en
    : COPY.vi;
}

function shortCommit(commit: string): string {
  return commit.slice(0, COMPLIANCE_CHANGE_EMAIL_COMMIT_LENGTH);
}

type Detail = { label: string; value: string };

/** The labelled lines of the e-mail, shared by the text and HTML renderings. */
function detailsOf(input: ComplianceChangeEmailInput, copy: Copy): Detail[] {
  const { payload } = input;
  const details: Detail[] = [];
  for (const repository of payload.repositories) {
    details.push({
      label: copy.repository,
      value: repository.repositoryFullName,
    });
    if (payload.emailType === COMPLIANCE_CHANGE_EMAIL_TYPES.CHANGE_DETECTED) {
      details.push(
        {
          label: copy.previousCommit,
          value: shortCommit(repository.previousCommit),
        },
        { label: copy.newCommit, value: shortCommit(repository.targetCommit) },
      );
    }
  }
  if (payload.emailType === COMPLIANCE_CHANGE_EMAIL_TYPES.MONITOR_PAUSED) {
    details.push({
      label: copy.pausedReasonLabel,
      value: copy.pausedReasons[payload.pauseReason],
    });
    return details;
  }
  if (payload.planFailureCode) {
    details.push({
      label: copy.changeHeading,
      value: copy.planFailed(payload.planFailureCode),
    });
    return details;
  }
  details.push(
    {
      label: copy.potentiallyAffected,
      value: String(payload.counts.potentiallyAffected),
    },
    {
      label: copy.unchangedCandidates,
      value: String(payload.counts.unchangedCandidates),
    },
  );
  return details;
}

function legalLines(input: ComplianceChangeEmailInput, copy: Copy): string[] {
  const legal = input.payload.legal ?? [];
  const shown = legal
    .slice(0, COMPLIANCE_CHANGE_EMAIL_MAX_LEGAL_ROWS)
    .map((entry) =>
      [
        entry.documentNumberRef,
        entry.locator,
        entry.effectiveDate
          ? `${copy.effectiveFrom} ${entry.effectiveDate}`
          : null,
        copy.affectedRules(entry.affectedRuleCount),
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
    );
  const hidden = legal.length - shown.length;
  return hidden > 0 ? [...shown, copy.moreLegal(hidden)] : shown;
}

function isChange(input: ComplianceChangeEmailInput): boolean {
  return (
    input.payload.emailType === COMPLIANCE_CHANGE_EMAIL_TYPES.CHANGE_DETECTED
  );
}

/**
 * Business purpose: Give the owner a subject that says at a glance whether a change was found or monitoring stopped.
 *
 * Business rules:
 * - Supports Vietnamese and English, defaulting to Vietnamese for any other locale.
 * - A pause has its own subject; a change subject names the repository only when exactly one repository changed.
 *
 * Execution flow:
 * 1. Resolve the language copy.
 * 2. Pick the pause or change subject.
 *
 * Failure cases:
 * - None; unsupported locales fall back to Vietnamese.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function buildComplianceChangeEmailSubject(
  locale: string,
  payload: ComplianceChangeEmailOutboxPayload,
): string {
  const copy = copyFor(locale);
  if (payload.emailType === COMPLIANCE_CHANGE_EMAIL_TYPES.MONITOR_PAUSED) {
    return copy.pausedSubject;
  }
  return copy.changeSubject(
    payload.repositories.length === 1
      ? (payload.repositories[0]?.repositoryFullName ?? null)
      : null,
  );
}

/**
 * Business purpose: Render the plain-text e-mail that tells the owner what changed (repository, previous and new commit,
 * candidate counts, legal changes) and what to do next, or why monitoring paused.
 *
 * Business rules:
 * - Commits are shortened for reading; counts are candidates, never a guarantee.
 * - Carries only opaque public data and the trusted link; no source, token or address.
 *
 * Execution flow:
 * 1. Resolve the language copy and the labelled lines.
 * 2. Append legal changes (change e-mails only), the action line and the link.
 *
 * Failure cases:
 * - None; an empty repository list renders only the heading, action and link.
 *
 * Side effects:
 * - Pure string formatting; no I/O.
 */
export function renderComplianceChangeEmailText(
  input: ComplianceChangeEmailInput,
): string {
  const copy = copyFor(input.locale);
  const change = isChange(input);
  const legal = legalLines(input, copy);
  return [
    copy.greeting,
    "",
    change ? copy.changeHeading : copy.pausedHeading,
    ...(change ? [copy.changeIntro] : []),
    "",
    ...detailsOf(input, copy).map((d) => `${d.label}: ${d.value}`),
    ...(change && legal.length > 0
      ? ["", `${copy.legalHeading}:`, ...legal.map((line) => `- ${line}`)]
      : []),
    "",
    `${copy.changeAction}: ${change ? copy.changeCta : copy.pausedAction}`,
    `${copy.openLine} ${input.reviewLink}`,
    "",
    copy.signoff,
  ].join("\n");
}

/**
 * Business purpose: Render the branded HTML e-mail that tells the owner what changed and what to do next, or why
 * monitoring paused.
 *
 * Business rules:
 * - Every interpolated value, including repository names, is HTML-escaped; nothing from a repository can inject markup.
 * - Uses the approved LCSP logo lockup through the shared inline attachment.
 *
 * Execution flow:
 * 1. Render one escaped row per labelled line and legal change from the row template.
 * 2. Render the outer template with a sentinel where the rows go, then swap the sentinel for the finished rows so they
 *    are not escaped twice.
 *
 * Failure cases:
 * - Missing template files propagate from `renderMailTemplate`.
 *
 * Side effects:
 * - Reads cached template files from disk.
 */
export function renderComplianceChangeEmailHtml(
  input: ComplianceChangeEmailInput,
): string {
  const copy = copyFor(input.locale);
  const change = isChange(input);
  const legal = legalLines(input, copy);
  const rows = [
    ...detailsOf(input, copy).map((d) =>
      renderMailTemplate("compliance-change-email-row.html", {
        label: d.label,
        value: d.value,
      }),
    ),
    ...(change && legal.length > 0
      ? [
          renderMailTemplate("compliance-change-email-row.html", {
            label: copy.legalHeading,
            value: legal.join(" | "),
          }),
        ]
      : []),
  ].join("");
  const outer = renderMailTemplate("compliance-change-email.html", {
    lang: copy.lang,
    subject: buildComplianceChangeEmailSubject(input.locale, input.payload),
    logoCid: LCSP_EMAIL_LOGO_CID,
    brandTag: copy.brandTag,
    heading: change ? copy.changeHeading : copy.pausedHeading,
    intro: change ? copy.changeIntro : "",
    detailsHtml: DETAILS_SENTINEL,
    actionLabel: `${copy.changeAction}: ${change ? copy.changeCta : copy.pausedAction}`,
    reviewLink: input.reviewLink,
    ctaLabel: change ? copy.changeCta : copy.pausedCta,
    footer: copy.footer,
  });
  return outer.replace(DETAILS_SENTINEL, () => rows);
}
