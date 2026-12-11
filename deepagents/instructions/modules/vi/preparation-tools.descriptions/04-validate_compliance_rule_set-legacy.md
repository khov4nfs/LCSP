"validate_compliance_rule_set.legacy": "Dry-run integrity của COMPLETE packet: dùng draft khi không có arguments hoặc complete packet theo schema legacy. Trả exact gaps để agent sửa, không cấp legal approval.",
  "validate_compliance_rule_set.authoring": "Kiểm current Rule candidates theo frozen inventory revision, grouped claim/provenance/fidelity gaps. Không arguments hoặc replacement packet. PASSED chuyển SUBMISSION_READY, không tự publish.",
  "validate_compliance_rule_set.direct": "Kiểm persisted Draft, exact source support, coverage, references, legal effects và rule bindings. Không arguments; trả errors cụ thể.",
  "submit_compliance_rule_set.legacy": "Claim completion, chạy deterministic integrity gate rồi submit đúng một lần. Gate rejected trả mechanical gaps về cùng agent để sửa. Prose không hoàn thành.",
  "submit_compliance_rule_set.authoring": "Explicit submit exact validated frozen-inventory draft đúng một lần qua Completion Gate, không arguments/replacement packet.",
  "submit_compliance_rule_set.direct": "Activate exact validated Rule Set Draft qua governed API; phải validation PASSED trước, không arguments.",
  "report_rule_set_source_blocked": "Kết thúc không submission chỉ khi pinned source không đọc được hoặc pins mâu thuẫn. Không dùng cho unfinished work, ambiguity hay validation errors. Giữ affected /legal-source path đúng schema.",
  "list_preparation_skills": "Chỉ quảng bá bốn skills allowlisted và methodology boundary. Nguồn luật luôn PINNED_SOURCE_ONLY, skills không cấp mutation/quyền pháp lý.",
  