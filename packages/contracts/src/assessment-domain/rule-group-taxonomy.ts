import {
  RULE_CATALOG_GROUP_IDS,
  type RuleCatalogGroupId,
} from "./rule-groups.ts";

/** Labels persisted with every group membership; the only place a group is named. */
export interface RuleCatalogGroupDefinition {
  readonly nameEn: string;
  readonly nameVi: string;
  readonly descriptionEn: string;
  readonly descriptionVi: string;
}

export const RULE_CATALOG_GROUP_DEFINITIONS: Readonly<
  Record<RuleCatalogGroupId, RuleCatalogGroupDefinition>
> = {
  [RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE]: {
    nameEn: "Consent and notice",
    nameVi: "Đồng ý và thông báo xử lý dữ liệu",
    descriptionEn:
      "Obtaining, recording and honouring consent (including guardian consent), and notifying data subjects of personal data processing.",
    descriptionVi:
      "Thu nhận, ghi nhận và tôn trọng sự đồng ý (gồm đồng ý của người giám hộ); thông báo cho chủ thể dữ liệu về việc xử lý dữ liệu cá nhân.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS]: {
    nameEn: "Data subject rights",
    nameVi: "Quyền của chủ thể dữ liệu",
    descriptionEn:
      "Access, correction, deletion, withdrawal and restriction requests, with channels and deadlines.",
    descriptionVi:
      "Tiếp nhận và xử lý yêu cầu xem, chỉnh sửa, xóa, rút đồng ý và hạn chế xử lý, kèm kênh và thời hạn.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_SHARING_AND_TRANSFER]: {
    nameEn: "Data sharing and transfer",
    nameVi: "Chia sẻ và chuyển giao dữ liệu",
    descriptionEn:
      "Disclosure to third parties, cross-border transfer, public release and advertising use of data.",
    descriptionVi:
      "Cung cấp cho bên thứ ba, chuyển xuyên biên giới, công khai và dùng dữ liệu cho quảng cáo.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_MODEL_LIFECYCLE]: {
    nameEn: "Data and model lifecycle",
    nameVi: "Vòng đời dữ liệu và mô hình",
    descriptionEn:
      "Collection limits, purpose limitation, data quality, provenance, retention, deletion and de-identification of data and training datasets.",
    descriptionVi:
      "Giới hạn thu thập, đúng mục đích, chất lượng, nguồn gốc, lưu trữ, xóa và khử nhận dạng dữ liệu, gồm dữ liệu huấn luyện.",
  },
  [RULE_CATALOG_GROUP_IDS.CYBERSECURITY_TECHNICAL_CONTROLS]: {
    nameEn: "Cybersecurity and technical controls",
    nameVi: "An ninh mạng và kiểm soát kỹ thuật",
    descriptionEn:
      "Access control, encryption, malware and intrusion defence, backup and secure system design.",
    descriptionVi:
      "Kiểm soát truy cập, mã hóa, phòng chống mã độc và xâm nhập, sao lưu và thiết kế hệ thống an toàn.",
  },
  [RULE_CATALOG_GROUP_IDS.INCIDENT_AND_BREACH_RESPONSE]: {
    nameEn: "Incident and breach response",
    nameVi: "Ứng phó sự cố và vi phạm dữ liệu",
    descriptionEn:
      "Detecting, recording, containing and notifying incidents and personal data breaches.",
    descriptionVi:
      "Phát hiện, ghi nhận, ngăn chặn và thông báo sự cố cùng vi phạm dữ liệu cá nhân.",
  },
  [RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE]: {
    nameEn: "AI risk management and assurance",
    nameVi: "Quản lý rủi ro và bảo đảm AI",
    descriptionEn:
      "AI risk classification, risk controls, impact and conformity assessment, testing, controlled trials, technical documentation and change control.",
    descriptionVi:
      "Phân loại và kiểm soát rủi ro AI, đánh giá tác động và hợp quy, kiểm thử, thử nghiệm có kiểm soát, hồ sơ kỹ thuật và kiểm soát thay đổi.",
  },
  [RULE_CATALOG_GROUP_IDS.USER_FACING_TRANSPARENCY]: {
    nameEn: "AI transparency and labeling",
    nameVi: "Minh bạch và gắn nhãn AI",
    descriptionEn:
      "Disclosing AI interaction, capabilities and limits, and labeling or watermarking AI-generated content (including preserving required marks).",
    descriptionVi:
      "Công bố tương tác AI, năng lực và giới hạn; gắn nhãn hoặc thủy vân nội dung do AI tạo ra (gồm cấm tẩy xóa dấu bắt buộc).",
  },
  [RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION]: {
    nameEn: "Human oversight and intervention",
    nameVi: "Giám sát và can thiệp của con người",
    descriptionEn:
      "Technical support for human monitoring, intervention, override and final decisions, including prohibiting obstruction of human control.",
    descriptionVi:
      "Hỗ trợ kỹ thuật cho giám sát, can thiệp, ghi đè và quyết định cuối cùng của con người, gồm cấm cản trở cơ chế giám sát.",
  },
  [RULE_CATALOG_GROUP_IDS.PROHIBITED_FUNCTIONS_CONTENT_SAFETY]: {
    nameEn: "Prohibited functions and content safety",
    nameVi: "Chức năng bị cấm và an toàn nội dung",
    descriptionEn:
      "Prohibited AI functions and preventing harmful, deceptive or discriminatory content, protecting children and vulnerable groups.",
    descriptionVi:
      "Chức năng AI bị cấm; ngăn nội dung gây hại, lừa dối hoặc phân biệt đối xử; bảo vệ trẻ em và nhóm dễ bị tổn thương.",
  },
  [RULE_CATALOG_GROUP_IDS.AUDIT_TRACEABILITY_ACCOUNTABILITY]: {
    nameEn: "Audit trail and accountability",
    nameVi: "Nhật ký, truy vết và giải trình",
    descriptionEn:
      "Logs, traceability, evidence retention, assigned responsibility, registration hooks and complaint handling.",
    descriptionVi:
      "Nhật ký, truy vết, lưu bằng chứng, phân định trách nhiệm, đầu mối đăng ký và tiếp nhận khiếu nại.",
  },
};

/** Stored on every membership created from an import declaration. */
export const RULE_CATALOG_GROUP_IMPORT_RATIONALE = {
  en: "Main group declared by the Assessment Rule import document.",
  vi: "Nhóm chính được khai báo trong tài liệu import Assessment Rule.",
} as const;
