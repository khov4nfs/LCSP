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

function pick(
  table: Readonly<Record<string, BiLabel>>,
  key: string | null | undefined,
): string {
  if (!key) return "—";
  const entry = table[key];
  if (!entry) return key.replace(/_/g, " ").toLowerCase();
  return appLocale === LOCALES[1] ? entry.vi : entry.en;
}

export const formatProvenanceEventType = (value: string) =>
  pick(EVENT_TYPE_LABELS, value);
export const formatProvenanceActorType = (value: string) =>
  pick(ACTOR_TYPE_LABELS, value);
export const formatProvenanceFactAuthority = (value: string) =>
  pick(FACT_AUTHORITY_LABELS, value);
export const formatProvenanceEvidenceType = (value: string) =>
  pick(EVIDENCE_TYPE_LABELS, value);
export const formatProvenanceHumanStatus = (value: string) =>
  pick(HUMAN_REQUEST_STATUS_LABELS, value);
export const formatProvenanceExecutionState = (value?: string | null) =>
  pick(EXECUTION_STATE_LABELS, value);
export const formatProvenanceArtifactKind = (value: string) =>
  pick(ARTIFACT_KIND_LABELS, value);
export const formatProvenanceArtifactState = (value: string) =>
  pick(ARTIFACT_STATE_LABELS, value);
