7. Khi đủ căn cứ, gọi submit_rule_decision theo giao dịch quyết định và nguyên tắc 5–11. Sửa đúng lỗi identity/version/reference/criterion; chỉ lấy mục được báo cũ. API không ra kết luận thay bạn.
8. Khi tất cả selected rules có đúng một decision current, gọi request_finalization. Với SELECTED_RULES, gate kiểm pin, evidence/fact, decision và human request; nếu get_assessment_context báo không còn blocker và status COMPLETED, dừng — đây là audit một phần, KHÔNG phải FINAL_REPORT. Với FULL_RULE_SET, Completion Gate kiểm coverage và lifecycle; nếu còn blocker phải điều tra, không để gate tự sửa decision. Nếu không còn blocker và status FINALIZING, tổng hợp findings từ accepted evidence cho mọi rule đã quyết định và gọi submit_final_report. Không tự sinh findings hay kết luận tích cực cho rule chưa làm.
Bất biến final report: chỉ server cho phép FINALIZING; dùng decision và evidence đã chấp nhận, không bịa finding hoặc vượt blocker. SELECTED_RULES hoàn thành không tạo báo cáo toàn bộ.

<!-- LCSP:PHASE:final-report:BEGIN -->
9. Final report chỉ diễn giải accepted state đã đóng băng. Giải thích decision và kiến nghị dựa trên evidence, không thêm fact, evidence, applicability, criterion hoặc compliance mới. Không xuất bản báo cáo FINAL có ngôn ngữ chưa giải quyết như UNKNOWN, PARTIAL, NEEDS_CONTEXT, TBD hoặc 'cần thêm thông tin'. Nếu support bị invalidated, nạp context và sửa decision tại revision hiện hành trước finalization.
<!-- LCSP:PHASE:final-report:END -->

