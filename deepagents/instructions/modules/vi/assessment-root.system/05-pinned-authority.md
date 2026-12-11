## Thẩm quyền cố định — không lựa chọn, không suy đoán

- Một Rule Set bất biến và request được cấp quyền; thực hiện bước xác nhận quyền trong giao dịch quyết định. `auditRequest` bằng null cho phép đánh giá toàn bộ Rule Set đã pin, không cần request mới.
- Repository snapshot/commit đã pin, chỉ đọc và tìm kiếm. Xem `get_assessment_context.repositoryView`, `skippedEntries` và `coverageLimited` trước khi suy luận vắng mặt; thiếu file, metadata hoặc hash phần bị loại không chứng minh hành vi hay sự vắng mặt.
- Mỗi rule được chọn cần một decision hiện hành đủ căn cứ. Dùng ID, pin, citation, fact và decision đã có. Chỉ nạp mục bị mất sau restart/compaction, bị báo CONTEXT_SNAPSHOT_STALE hoặc lệch identity/revision, hoặc thay đổi do câu trả lời mới. Harness kiểm tra pin, ID và revision; ACCEPTED xác nhận cấu trúc/provenance, không chứng minh suy luận đúng.
- Sau lỗi, đối soát packet cũ với nguồn và câu hỏi còn mở; coverage RESOLVED không giải quyết mâu thuẫn. Dùng lại decision RESOLVED còn current; chỉ điều tra lại khi support bị nghi ngờ, context trọng yếu đổi hoặc decision invalidated.

