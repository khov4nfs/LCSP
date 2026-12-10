import { LOCALES } from "@lcsp/contracts/shared";
import { appLocale } from "@/lib/locale";

type BiLabel = { readonly vi: string; readonly en: string };

const EVENT_TYPE_LABELS: Readonly<Record<string, BiLabel>> = {
  ASSESSMENT_LIFECYCLE_CHANGED: {
    vi: "Thay đổi trạng thái đánh giá",
    en: "Assessment status updated",
  },
  EXECUTION_STATE_CHANGED: {
    vi: "Cập nhật tiến trình xử lý",
    en: "Processing state updated",
  },
  ACTIVITY_RECORDED: {
    vi: "Ghi nhận hoạt động kiểm tra",
    en: "Audit activity recorded",
  },
  EVIDENCE_ACCEPTED: {
    vi: "Tiếp nhận bằng chứng",
    en: "Evidence accepted",
  },
  DECISION_ACCEPTED: {
    vi: "Ghi nhận kết luận quy tắc",
    en: "Rule decision recorded",
  },
  HUMAN_RESOLUTION_CHANGED: {
    vi: "Cập nhật yêu cầu bổ sung thông tin",
    en: "Information request updated",
  },
  ASSESSMENT_PINS_RECORDED: {
    vi: "Ghi nhận nguồn dữ liệu đánh giá",
    en: "Assessment sources pinned",
  },
  FINAL_REPORT_GENERATED: {
    vi: "Xuất báo cáo cuối cùng",
    en: "Final report generated",
  },
};

const ACTOR_TYPE_LABELS: Readonly<Record<string, BiLabel>> = {
  API: { vi: "Hệ thống", en: "System" },
  RUNTIME: { vi: "Tiến trình phân tích", en: "Analysis engine" },
  ASSESSMENT_ROOT: { vi: "Trình điều phối đánh giá", en: "Assessment coordinator" },
  CUSTOMER: { vi: "Khách hàng", en: "Customer" },
  ADMIN: { vi: "Quản trị viên", en: "Administrator" },
};

const FACT_AUTHORITY_LABELS: Readonly<Record<string, BiLabel>> = {
  HUMAN_PROVIDED: { vi: "Khách hàng cung cấp", en: "Customer provided" },
  EVIDENCE_CITED: { vi: "Trích xuất từ bằng chứng", en: "Cited from evidence" },
};

const EVIDENCE_TYPE_LABELS: Readonly<Record<string, BiLabel>> = {
  REPOSITORY_SOURCE: { vi: "Mã nguồn kho lưu trữ", en: "Repository source" },
  REPOSITORY_DOCUMENT: { vi: "Tài liệu gốc trong kho lưu trữ", en: "Original repository document" },
  SEARCH_COVERAGE: { vi: "Phạm vi quét mã nguồn", en: "Repository search coverage" },
  HUMAN_ANSWER: { vi: "Câu trả lời của khách hàng", en: "Customer answer" },
};

const HUMAN_REQUEST_STATUS_LABELS: Readonly<Record<string, BiLabel>> = {
  OPEN: { vi: "Chờ trả lời", en: "Needs response" },
  RESOLVED: { vi: "Đã trả lời", en: "Answered" },
  SUPERSEDED: { vi: "Đã thay thế", en: "Superseded" },
  CANCELLED: { vi: "Đã hủy", en: "Cancelled" },
};

const EXECUTION_STATE_LABELS: Readonly<Record<string, BiLabel>> = {
  RUNNING: { vi: "Đang phân tích", en: "Running" },
  COMPLETED: { vi: "Đã hoàn tất", en: "Completed" },
  SUCCEEDED: { vi: "Đã hoàn tất", en: "Completed" },
  PAUSED: { vi: "Đang tạm dừng", en: "Paused" },
  QUEUED: { vi: "Đang chờ xử lý", en: "Queued" },
  FAILED: { vi: "Gặp lỗi", en: "Failed" },
  IDLE: { vi: "Chờ khởi chạy", en: "Idle" },
};

const ARTIFACT_KIND_LABELS: Readonly<Record<string, BiLabel>> = {
  FINAL_REPORT: { vi: "Báo cáo cuối cùng", en: "Final report" },
};

const ARTIFACT_STATE_LABELS: Readonly<Record<string, BiLabel>> = {
  ACTIVE: { vi: "Đang hiệu lực", en: "Active" },
  SUPERSEDED: { vi: "Đã thay thế", en: "Superseded" },
};

/**
 * Business purpose: Resolve a business-friendly localized label for an internal provenance enum key.
 * Business rules:
 * - Uses the active `appLocale` to pick Vietnamese or English copy from the lookup table.
 * - Never exposes raw `SCREAMING_SNAKE_CASE` tokens directly when a human label exists.
 * Execution flow:
 * 1. Return an em dash when the input key is nullish or empty.
 * 2. Look up the key in the provided bilingual label table.
 * 3. Return the localized string or a lowercased space-separated fallback when unmapped.
 * Failure cases:
 * - Missing or unmapped keys return an em dash or lowercase readable fallback text.
 * Side effects:
 * - None; pure formatting helper.
 */
function pick(
  table: Readonly<Record<string, BiLabel>>,
  key: string | null | undefined,
): string {
  if (!key) return "—";
  const entry = table[key];
  if (!entry) return key.replace(/_/g, " ").toLowerCase();
  return appLocale === LOCALES[1] ? entry.vi : entry.en;
}

/**
 * Business purpose: Format a provenance timeline event type code into a business-friendly label.
 * Business rules:
 * - Maps internal audit event tokens to plain language suitable for compliance reviewers.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `EVENT_TYPE_LABELS`.
 * Failure cases:
 * - Unrecognized event types fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceEventType = (value: string) =>
  pick(EVENT_TYPE_LABELS, value);

/**
 * Business purpose: Format a provenance actor type code into a business-friendly label.
 * Business rules:
 * - Maps system, agent, and human actor codes into clear reviewer-facing roles.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `ACTOR_TYPE_LABELS`.
 * Failure cases:
 * - Unrecognized actor types fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceActorType = (value: string) =>
  pick(ACTOR_TYPE_LABELS, value);

/**
 * Business purpose: Format a fact authority code into a business-friendly provenance label.
 * Business rules:
 * - Distinguishes customer-confirmed, repository-observed, and inferred facts in plain language.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `FACT_AUTHORITY_LABELS`.
 * Failure cases:
 * - Unrecognized authority codes fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceFactAuthority = (value: string) =>
  pick(FACT_AUTHORITY_LABELS, value);

/**
 * Business purpose: Format an accepted evidence type code into a business-friendly label.
 * Business rules:
 * - Replaces internal artifact/evidence identifiers with plain compliance terminology.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `EVIDENCE_TYPE_LABELS`.
 * Failure cases:
 * - Unrecognized evidence types fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceEvidenceType = (value: string) =>
  pick(EVIDENCE_TYPE_LABELS, value);

/**
 * Business purpose: Format a human information request status into a business-friendly label.
 * Business rules:
 * - Displays open, resolved, or cancelled status in the active locale.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `HUMAN_REQUEST_STATUS_LABELS`.
 * Failure cases:
 * - Unrecognized status values fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceHumanStatus = (value: string) =>
  pick(HUMAN_REQUEST_STATUS_LABELS, value);

/**
 * Business purpose: Format an assessment execution state into a business-friendly label.
 * Business rules:
 * - Normalizes nullish or active execution states for the provenance header badge.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `EXECUTION_STATE_LABELS`.
 * Failure cases:
 * - Nullish values return an em dash; unrecognized states fall back to lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceExecutionState = (value?: string | null) =>
  pick(EXECUTION_STATE_LABELS, value);

/**
 * Business purpose: Format an audit artifact kind code into a business-friendly label.
 * Business rules:
 * - Translates internal artifact categories into reviewer-facing document/evidence names.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `ARTIFACT_KIND_LABELS`.
 * Failure cases:
 * - Unrecognized artifact kinds fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceArtifactKind = (value: string) =>
  pick(ARTIFACT_KIND_LABELS, value);

/**
 * Business purpose: Format an audit artifact lifecycle state into a business-friendly label.
 * Business rules:
 * - Indicates whether an artifact is active or superseded in plain language.
 * Execution flow:
 * 1. Delegate lookup to `pick` with `ARTIFACT_STATE_LABELS`.
 * Failure cases:
 * - Unrecognized artifact states fall back to readable lowercase text.
 * Side effects:
 * - None; pure formatting helper.
 */
export const formatProvenanceArtifactState = (value: string) =>
  pick(ARTIFACT_STATE_LABELS, value);
