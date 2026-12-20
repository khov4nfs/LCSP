# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T07 (`Kowshik-18/credit_score_engine`)

- **Tổ chức giả lập:** Công ty Tài chính Tiêu dùng Tín Phát Việt (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Public Django consumer-credit web portal in Vietnam running an on-prem scikit-learn credit scoring model for adult borrowers (ages 20-65) with manual underwriting review.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Tổ chức tài chính tiêu dùng tư nhân tại Việt Nam (Công ty Tài chính Tiêu dùng Tín Phát Việt, 25 chuyên viên thẩm định, ~2.000 hồ sơ vay/tháng) vận hành cổng web Django công khai có tài khoản khách hàng dưới tên mình (vừa phát triển tích hợp, nhà cung cấp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Backend chạy mô hình `scikit-learn` nội bộ (`pickle`/`joblib`) để chấm điểm tín dụng và gợi ý duyệt/từ chối vay từ hồ sơ ví/tài chính (`WalletInfo`, thu nhập, lịch sử giao dịch).

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ khách vay trưởng thành 20–65 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (chấm điểm tín dụng và xét duyệt khoản vay tiêu dùng ảnh hưởng trực tiếp quyền lợi tài chính). Dữ liệu tài chính, thu nhập, lịch sử giao dịch và điểm tín dụng là dữ liệu cá nhân nhạy cảm; AI KHÔNG tự động từ chối khoản vay — chuyên viên thẩm định duyệt cuối 100% và khách hàng có quyền yêu cầu thẩm định thủ công không dùng AI.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: máy chủ ứng dụng và CSDL đặt hoàn toàn tại Việt Nam (on-prem trung tâm dữ liệu Hà Nội & DR Đà Nẵng; KHÔNG cloud nước ngoài, KHÔNG gọi API LLM ngoài, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu cá nhân có thu phí). Đã lập hồ sơ DPIA và lưu đầy đủ nhật ký xử lý tín dụng theo quy định ngành tài chính.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch trước khi nộp hồ sơ (mục đích, dữ liệu tài chính, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý cho chấm điểm tín dụng AI (không đồng ý vẫn nộp hồ sơ thẩm định thủ công); sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, hạn chế, phản đối, giải trình điểm AI, xuất JSON/CSV); đã diễn tập xử lý xem/sửa/rút đồng ý ngày 03/12/2026 hoàn tất trong 48h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU cơ chế xóa vật lý tự động và TTL cho hồ sơ vay cũ trong các bản sao lưu; hồ sơ khách hàng đã đóng & nhật ký hệ thống dịch vụ công khai hiện cấu hình lưu 365 ngày (< chuẩn tối thiểu 24 tháng / 730 ngày tại Việt Nam).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: xác thực tài khoản mạnh, MFA bắt buộc cho thẩm định viên/admin, phân quyền RBAC chặt, mã hóa DB AES-256 & TLS 1.3, log truy cập tập trung chống sửa có cảnh báo truy cập trái phép/đọc hàng loạt/rò rỉ nội bộ, feature flag tạm dừng AI & rollback, quy trình ứng phó & báo cáo sự cố 72h (không có sự cố nghiêm trọng trong kỳ). Giao diện ghi rõ 'Điểm tín dụng gợi ý bởi AI — thẩm định viên duyệt cuối', kiểm soát đầu vào tránh giả mạo/nội dung vi phạm.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có quy trình thẩm định 2 lớp và giải trình lý do từ chối. HIỆN CÒN THIẾU: (1) chưa hoàn tất đánh giá sự phù hợp (conformity assessment), kiểm định thiên lệch/công bằng theo nhóm khách vay và quản trị chất lượng dữ liệu huấn luyện/kiểm thử; (2) chưa có xóa vật lý tự động + TTL cho backup, chưa đáp ứng quy trình xóa dứt điểm theo yêu cầu/hết mục đích trên bản sao lưu, và ngưỡng lưu hồ sơ/log 365 ngày chưa đạt chuẩn 730 ngày; (3) chưa thiết lập quét lỗ hổng/mã độc định kỳ cho dependencies Python/Django và chưa lập danh mục giấy phép/attribution đầy đủ.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, giáo dục, y tế, tuyển dụng/quản lý lao động, trẻ em, sinh trắc học/camera, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
