# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T26 (`commaai/openpilot`)

- **Tổ chức giả lập:** Công ty Giải pháp Hỗ trợ Lái xe Thông minh Minh Quân Auto (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Internal edge ADAS and infrared driver-monitoring deployment on 15 commercial fleet vehicles in Vietnam (25 adult drivers, ages 24-55) running offline ONNX models.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp tư nhân Việt Nam (Công ty Giải pháp Hỗ trợ Lái xe Thông minh Minh Quân Auto) triển khai thử nghiệm nội bộ thiết bị gắn xe (edge, offline trong phiên lái) trên đội xe dịch vụ 15 xe với 25 tài xế chuyên nghiệp dưới tên mình (vừa tích hợp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Thiết bị chạy 2 mô hình ONNX trực tiếp trên phần cứng: `driving_supercombo.onnx` (hỗ trợ giữ làn/phanh thích ứng — ADAS) và `dmonitoring_model.onnx` (camera hồng ngoại giám sát sự tập trung của tài xế); KHÔNG mở cổng dịch vụ công cộng.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ 25 tài xế chuyên nghiệp trưởng thành 24–55 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (AI điều khiển/hỗ trợ vận hành phương tiện giao thông đường bộ liên quan trực tiếp an toàn tính mạng + camera giám sát tài xế). Video cabin hồng ngoại là dữ liệu cá nhân nhạy cảm; tài xế luôn giữ tay lái, là người điều khiển cuối và có thể ngắt hệ thống ngay lập tức bằng phanh/vô-lăng/công tắc cứng.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: suy luận 100% offline trên thiết bị biên gắn xe; khi xe về bãi, log hành trình được đồng bộ vào máy chủ nội bộ đặt tại TP.HCM (KHÔNG thuê cloud nước ngoài, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu cho bên thứ ba). Có nhãn thông báo rõ trong cabin về camera giám sát sự tập trung; đã lập hồ sơ DPIA nội bộ.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch bằng văn bản cho tài xế trước khi tham gia thử nghiệm (mục đích an toàn lái xe, camera hồng ngoại không ghi âm, không dùng để phạt tự động, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm vào hợp đồng lao động, mặc định bỏ chọn, im lặng không phải đồng ý (tài xế không đồng ý được phân công xe thường); sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, giải trình cảnh báo AI); đã diễn tập xử lý xem/rút đồng ý ngày 03/12/2026 hoàn tất trong 24h; KHÔNG phát sinh yêu cầu bị từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU quy trình tự động xóa đoạn video cabin & nhật ký lái xe của tài xế nghỉ việc/hết thời hạn thử nghiệm (chưa cấu hình thời hạn lưu hồ sơ lao động chuẩn, chưa có TTL và xóa vật lý tự động trên bộ nhớ thiết bị và bản sao lưu máy chủ).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: mã hóa bộ nhớ thiết bị & máy chủ AES-256, kết nối đồng bộ TLS 1.3, tài khoản quản trị riêng có MFA, phân quyền RBAC, quét lỗ hổng/mã độc định kỳ cho firmware & dependencies, log truy cập tập trung chống sửa có cảnh báo bất thường, kiểm tra SHA-256 trước khi nạp model ONNX, công tắc ngắt AI cứng & rollback phiên bản nhanh, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố giao thông/an ninh nghiêm trọng trong kỳ). Màn hình xe hiển thị rõ trạng thái 'Hệ thống hỗ trợ lái AI đang bật — tài xế giữ quyền kiểm soát'.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có đào tạo tài xế và cơ chế ngắt khẩn cấp. HIỆN CÒN THIẾU: (1) chưa hoàn tất đánh giá sự phù hợp (conformity assessment) và kiểm định độ tin cậy/thiên lệch của mô hình trên điều kiện giao thông Việt Nam, chưa hoàn thiện quản trị chất lượng dữ liệu huấn luyện/kiểm thử; (2) chưa có quy trình xóa vật lý tự động video cabin/hồ sơ tài xế nghỉ việc + TTL backup; (3) chưa lập xong danh mục giấy phép/attribution đầy đủ cho toàn bộ mã nguồn, weights ONNX và thư viện C++/Python.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, giáo dục, y tế, tài chính/ngân hàng/tín dụng, tuyển dụng CV, trẻ em, mạng xã hội, quảng cáo hành vi, ghi âm cabin, ghi hình công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
