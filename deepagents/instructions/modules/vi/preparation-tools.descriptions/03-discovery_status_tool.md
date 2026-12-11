"discovery_status_tool": "Đọc durable frontier theo claim file, remaining locators, waiting references; coordinator dùng assignments exact và chỉ finalize khi discoveryCompleteEligible=true.",
  "get_next_legal_analysis_package": "Lấy một bounded Article-based package gồm pending units, exact ancestors, references. Units hoàn thành không giao lại; không request song song với submission.",
  "get_rule_set_draft_candidate": "Đọc facts/evidence của một candidate persisted để sửa có mục tiêu; không dựng lại cả Article draft.",
  "submit_rule_set_draft_candidates": "Persist legal candidates có source support và review accounting theo SUBMISSION_SCHEMA. Giữ exact pins, quotes, ancestor context, references, effects và truthful source dispositions. Rejected chưa lưu candidate; accepted có nextPackage để tiếp tục.",
  "correct_rule_set_draft_submission": "Chỉ sửa fields của submission rejected gần nhất, giữ mọi authored facts khác. Patch gồm path và value theo JSON pointer; stale draft phải reload package; không xóa candidate chưa accepted.",
  "record_preparation_progress": "Ghi findings có nguồn, unresolved work và next factual action vào execution-local ledger; không phải legal output hoặc chain-of-thought. Không ghi secrets, private reasoning hoặc source ngoài pins.",
  "add_to_packet_draft": "Thêm một phần packet bằng small calls; item định danh theo label. Gửi lại cùng label để sửa, giữ item khác; không thay frozen claim accounting.",
  "remove_from_packet_draft": "Xóa theo label, chỉ items được latest validation failures cho phép. Sửa item khác bằng gửi lại cùng label.",
  