# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T12 (`AI-Resume-Filtering/AI-Powered-Resume-Filtering-and-Ranking`)

- **Tổ chức giả lập:** Công ty Cổ phần Tuyển dụng Nhân Tài Việt (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Public recruitment ATS platform in Vietnam using Python NLP/OCR, RandomForestClassifier, and OpenAI Embeddings API to rank adult candidate CVs (ages 20-55) with HR review.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp tuyển dụng tư nhân tại Việt Nam (Công ty Cổ phần Tuyển dụng Nhân Tài Việt, 10 chuyên viên HR, ~1.500 CV ứng viên/tháng) vận hành nền tảng web ATS công khai cho ứng viên nộp CV dưới tên mình (vừa phát triển tích hợp, nhà cung cấp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Backend Python trích xuất NLP + OCR, chạy `RandomForestClassifier` (`scikit-learn`) và gọi OpenAI Embeddings REST API (`text-embedding-3-small`, máy chủ Mỹ) để xếp hạng và lọc CV tự động.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ ứng viên trưởng thành 20–55 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (AI sàng lọc, xếp hạng CV tuyển dụng ảnh hưởng trực tiếp cơ hội việc làm). Hồ sơ CV chứa dữ liệu cá nhân và lịch sử công tác; AI KHÔNG tự động gửi email từ chối — chuyên viên HR duyệt cuối 100% danh sách rút gọn và ứng viên có quyền yêu cầu HR xem hồ sơ thủ công không qua AI.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & chuyển dữ liệu: máy chủ web & CSDL đặt tại Việt Nam, nhưng luồng tạo vector CV gửi nội dung văn bản sang OpenAI API tại Mỹ (chuyển dữ liệu cá nhân ra nước ngoài — đã lập hồ sơ DPIA/TIA và ký DPA với OpenAI, lọc bỏ số CCCD trước khi nhúng). KHÔNG bán hay chuyển giao dữ liệu CV có thu phí cho bên thứ ba.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch trên trang nộp hồ sơ (mục đích tuyển dụng, dùng AI xếp hạng & gửi văn bản sang OpenAI, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý (ứng viên không đồng ý AI vẫn nộp qua email HR đọc thủ công); sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, hạn chế, phản đối, giải trình xếp hạng AI); đã diễn tập xử lý xem/sửa/rút đồng ý ngày 05/12/2026 hoàn tất trong 48h; KHÔNG phát sinh yêu cầu bị từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU quy trình tự động xóa CV ứng viên không trúng tuyển và hồ sơ lao động hết hạn lưu trữ (chưa đặt TTL xóa vật lý trên CSDL/kho file/backup); dữ liệu gửi sang OpenAI API chưa có API xóa/sửa trực tiếp phía nhà cung cấp cloud; thời hạn lưu hồ sơ tài khoản & nhật ký hệ thống dịch vụ công khai hiện cấu hình 180 ngày (< chuẩn tối thiểu 24 tháng / 730 ngày tại Việt Nam).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: xác thực tài khoản riêng cho ứng viên & HR, MFA cho HR/admin, phân quyền RBAC theo tin tuyển dụng, mã hóa lưu trữ AES-256 & TLS 1.3, log truy cập tập trung chống sửa có cảnh báo đọc hàng loạt/sai quyền/rò rỉ nội bộ, feature flag tắt AI & rollback, quy trình ứng phó & báo cáo sự cố 72h (không có sự cố nghiêm trọng trong kỳ). Giao diện hiển thị rõ 'Hệ thống có sử dụng AI hỗ trợ sàng lọc hồ sơ — HR duyệt cuối', kiểm duyệt nội dung vi phạm.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có quy trình HR duyệt lại hồ sơ. HIỆN CÒN THIẾU: (1) chưa hoàn tất đánh giá sự phù hợp (conformity assessment), kiểm định thiên lệch giới tính/độ tuổi và quản trị chất lượng dữ liệu huấn luyện; (2) chưa có quy trình xóa vật lý tự động CV ứng viên trượt/hồ sơ hết hạn + TTL backup, chưa có cơ chế xóa trực tiếp phía cloud OpenAI, và ngưỡng lưu hồ sơ/log 180 ngày chưa đạt chuẩn 730 ngày; (3) chưa quét lỗ hổng/mã độc định kỳ cho dependencies Python và chưa lập danh mục giấy phép/attribution đầy đủ.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, giáo dục, y tế, tài chính/ngân hàng/tín dụng, trẻ em, sinh trắc học/camera, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình nơi công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
