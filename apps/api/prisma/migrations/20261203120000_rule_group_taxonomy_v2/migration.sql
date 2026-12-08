-- Import-declared main groups are self-approved at activation, so the two-person CHECK is relaxed:
-- an APPROVED row still needs an approver and a timestamp.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = '"RuleCatalogGroupMembership"'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%submittedBy%'
  LOOP
    EXECUTE format('ALTER TABLE "RuleCatalogGroupMembership" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE "RuleCatalogGroupMembership"
  ADD CONSTRAINT "RuleCatalogGroupMembership_approved_has_approver"
  CHECK ("state" <> 'APPROVED' OR ("approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL));

-- Taxonomy V2: swap the enum, mapping the two retired V1 groups to their successors.
ALTER TYPE "RuleCatalogGroupId" RENAME TO "RuleCatalogGroupId_v1";
CREATE TYPE "RuleCatalogGroupId" AS ENUM (
  'CONSENT_AND_NOTICE',
  'DATA_SUBJECT_RIGHTS',
  'DATA_SHARING_AND_TRANSFER',
  'DATA_MODEL_LIFECYCLE',
  'CYBERSECURITY_TECHNICAL_CONTROLS',
  'INCIDENT_AND_BREACH_RESPONSE',
  'AI_RISK_MANAGEMENT_ASSURANCE',
  'USER_FACING_TRANSPARENCY',
  'HUMAN_OVERSIGHT_INTERVENTION',
  'PROHIBITED_FUNCTIONS_CONTENT_SAFETY',
  'AUDIT_TRACEABILITY_ACCOUNTABILITY'
);
ALTER TABLE "RuleCatalogGroupMembership"
  ALTER COLUMN "groupId" TYPE "RuleCatalogGroupId"
  USING (
    CASE "groupId"::text
      WHEN 'ARCHITECTURE_SAFETY_BY_DESIGN' THEN 'CYBERSECURITY_TECHNICAL_CONTROLS'
      WHEN 'TESTING_CHANGE_ASSURANCE' THEN 'AI_RISK_MANAGEMENT_ASSURANCE'
      ELSE "groupId"::text
    END
  )::"RuleCatalogGroupId";
DROP TYPE "RuleCatalogGroupId_v1";

-- Re-label every stored membership with the V2 name and description of its (possibly remapped) group.
UPDATE "RuleCatalogGroupMembership" AS m
SET "taxonomyVersion" = 'LCSP_RULE_THEMES_V2',
    "nameEn" = v."nameEn",
    "nameVi" = v."nameVi",
    "descriptionEn" = v."descriptionEn",
    "descriptionVi" = v."descriptionVi"
FROM (VALUES
  ('CONSENT_AND_NOTICE', 'Consent and notice', 'Đồng ý và thông báo xử lý dữ liệu', 'Obtaining, recording and honouring consent (including guardian consent), and notifying data subjects of personal data processing.', 'Thu nhận, ghi nhận và tôn trọng sự đồng ý (gồm đồng ý của người giám hộ); thông báo cho chủ thể dữ liệu về việc xử lý dữ liệu cá nhân.'),
  ('DATA_SUBJECT_RIGHTS', 'Data subject rights', 'Quyền của chủ thể dữ liệu', 'Access, correction, deletion, withdrawal and restriction requests, with channels and deadlines.', 'Tiếp nhận và xử lý yêu cầu xem, chỉnh sửa, xóa, rút đồng ý và hạn chế xử lý, kèm kênh và thời hạn.'),
  ('DATA_SHARING_AND_TRANSFER', 'Data sharing and transfer', 'Chia sẻ và chuyển giao dữ liệu', 'Disclosure to third parties, cross-border transfer, public release and advertising use of data.', 'Cung cấp cho bên thứ ba, chuyển xuyên biên giới, công khai và dùng dữ liệu cho quảng cáo.'),
  ('DATA_MODEL_LIFECYCLE', 'Data and model lifecycle', 'Vòng đời dữ liệu và mô hình', 'Collection limits, purpose limitation, data quality, provenance, retention, deletion and de-identification of data and training datasets.', 'Giới hạn thu thập, đúng mục đích, chất lượng, nguồn gốc, lưu trữ, xóa và khử nhận dạng dữ liệu, gồm dữ liệu huấn luyện.'),
  ('CYBERSECURITY_TECHNICAL_CONTROLS', 'Cybersecurity and technical controls', 'An ninh mạng và kiểm soát kỹ thuật', 'Access control, encryption, malware and intrusion defence, backup and secure system design.', 'Kiểm soát truy cập, mã hóa, phòng chống mã độc và xâm nhập, sao lưu và thiết kế hệ thống an toàn.'),
  ('INCIDENT_AND_BREACH_RESPONSE', 'Incident and breach response', 'Ứng phó sự cố và vi phạm dữ liệu', 'Detecting, recording, containing and notifying incidents and personal data breaches.', 'Phát hiện, ghi nhận, ngăn chặn và thông báo sự cố cùng vi phạm dữ liệu cá nhân.'),
  ('AI_RISK_MANAGEMENT_ASSURANCE', 'AI risk management and assurance', 'Quản lý rủi ro và bảo đảm AI', 'AI risk classification, risk controls, impact and conformity assessment, testing, controlled trials, technical documentation and change control.', 'Phân loại và kiểm soát rủi ro AI, đánh giá tác động và hợp quy, kiểm thử, thử nghiệm có kiểm soát, hồ sơ kỹ thuật và kiểm soát thay đổi.'),
  ('USER_FACING_TRANSPARENCY', 'AI transparency and labeling', 'Minh bạch và gắn nhãn AI', 'Disclosing AI interaction, capabilities and limits, and labeling or watermarking AI-generated content (including preserving required marks).', 'Công bố tương tác AI, năng lực và giới hạn; gắn nhãn hoặc thủy vân nội dung do AI tạo ra (gồm cấm tẩy xóa dấu bắt buộc).'),
  ('HUMAN_OVERSIGHT_INTERVENTION', 'Human oversight and intervention', 'Giám sát và can thiệp của con người', 'Technical support for human monitoring, intervention, override and final decisions, including prohibiting obstruction of human control.', 'Hỗ trợ kỹ thuật cho giám sát, can thiệp, ghi đè và quyết định cuối cùng của con người, gồm cấm cản trở cơ chế giám sát.'),
  ('PROHIBITED_FUNCTIONS_CONTENT_SAFETY', 'Prohibited functions and content safety', 'Chức năng bị cấm và an toàn nội dung', 'Prohibited AI functions and preventing harmful, deceptive or discriminatory content, protecting children and vulnerable groups.', 'Chức năng AI bị cấm; ngăn nội dung gây hại, lừa dối hoặc phân biệt đối xử; bảo vệ trẻ em và nhóm dễ bị tổn thương.'),
  ('AUDIT_TRACEABILITY_ACCOUNTABILITY', 'Audit trail and accountability', 'Nhật ký, truy vết và giải trình', 'Logs, traceability, evidence retention, assigned responsibility, registration hooks and complaint handling.', 'Nhật ký, truy vết, lưu bằng chứng, phân định trách nhiệm, đầu mối đăng ký và tiếp nhận khiếu nại.')
) AS v("groupId", "nameEn", "nameVi", "descriptionEn", "descriptionVi")
WHERE m."groupId"::text = v."groupId";

-- The proposal table only held derived, never-assigned proposals.
DROP TABLE "RuleCatalogGroupingProposal";
