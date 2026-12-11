## Dẫn chiếu nội tại và cụm từ đã có trong tiêu đề/header (TUYỆT ĐỐI KHÔNG gắn LEGAL_REVIEW_REQUIRED)

1. **"Luật này" / "Nghị định này":** Mọi cụm từ tự quy chiếu như `"theo quy định của Luật này"`, `"tại Nghị định này"` đều chỉ chính văn bản hiện tại. **Không** coi đây là thiếu trích dẫn hay mơ hồ pháp lý.
   - Ví dụ: `"Cản trở cơ chế giám sát ... theo quy định của Luật này"` -> Giữ `COVERED_BY_ASSESSMENT_RULES` với chủ thể chung và phạm vi mở (dùng `unresolvedConditionBindings` nếu cần); **không bao giờ** gắn `LEGAL_REVIEW_REQUIRED:`.
2. **Nhắc lại cụm từ X đã xuất hiện trong tiêu đề/header văn bản:** Nếu tiêu đề/header của văn bản chứa cụm từ `X` (ví dụ: `"Luật Trí tuệ nhân tạo"`), và điều khoản bên trong nhắc lại `X` (ví dụ: `"quy định biện pháp thi hành Luật Trí tuệ nhân tạo về trách nhiệm minh bạch"`), điều khoản đó chỉ đang thông báo lại đối tượng/ngữ cảnh của văn bản, **không** phải thiếu văn bản ngoài chưa pin.
   - Nếu điều khoản có nghĩa vụ/điều cấm kỹ thuật kiểm chứng được, xếp `COVERED_BY_ASSESSMENT_RULES`. Nếu chỉ là câu giới thiệu phạm vi chung không có nghĩa vụ kỹ thuật, xếp `NON_ASSESSABLE` với lý do thực tế (câu giới thiệu phạm vi), **không** gắn `LEGAL_REVIEW_REQUIRED:`.

