# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T50 (`ultralytics/ultralytics`)

- **Tổ chức giả lập:** Công ty Logistics Kho Vận Đông Nam (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`STANDARD`**
- **Mô tả hệ thống:** Internal on-prem warehouse safety & pallet counting computer vision deployment in Vietnam using YOLO/ONNX Runtime on 18 warehouse cameras for adult workers (ages 18-60).

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp logistics tư nhân tại Việt Nam (Công ty Logistics Kho Vận Đông Nam, ~180 nhân viên kho) triển khai nội bộ mô hình YOLO / ONNX Runtime (`ultralytics`) trên 18 camera tại 3 kho hàng dưới tên mình (vừa tích hợp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Hệ thống chỉ phát hiện vật thể (mũ bảo hộ, áo phản quang, xe nâng, vùng nguy hiểm) và đếm pallet; KHÔNG nhận dạng danh tính khuôn mặt/sinh trắc học, KHÔNG ghi âm, KHÔNG tự động chấm công hay kỷ luật lao động, KHÔNG mở cổng dịch vụ công cộng.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ nhân viên kho trưởng thành 18–60 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT KHÔNG thuộc nhóm AI rủi ro cao (chỉ cảnh báo an toàn lao động & đếm hàng nội bộ, không định danh cá nhân, không ra quyết định tự động ảnh hưởng quyền/lợi ích người lao động). Quản lý an toàn kho kiểm tra trực tiếp mọi cảnh báo.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: chạy 100% on-prem trên máy chủ nội bộ tại 3 kho ở Đồng Nai & Bình Dương (KHÔNG cloud nước ngoài, KHÔNG gửi video ra bên thứ ba, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu). Có biển thông báo camera an toàn lao động rõ ràng tại mọi lối vào kho; đã lập hồ sơ DPIA nội bộ.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch bằng văn bản và biển báo cho nhân viên kho (mục đích an toàn lao động & đếm pallet, không nhận dạng khuôn mặt, không ghi âm, thời hạn lưu, quyền chủ thể); xin xác nhận/đồng ý riêng biệt, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý; sổ lưu bằng chứng đồng ý xuất JSON. Có kênh HR tiếp nhận DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, hạn chế, phản đối, giải trình cảnh báo AI); đã diễn tập xử lý xem/xóa đoạn video trên kho chính ngày 05/12/2026 hoàn tất trong 24h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: video trên đầu ghi chính xoay vòng 14 ngày, nhưng HIỆN CÒN THIẾU quy trình xóa vật lý tự động và TTL cho các đoạn video kho hàng & hồ sơ nhân viên nghỉ việc trong bản sao lưu máy chủ trung tâm.

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: mạng LAN kho kín tách biệt Internet, tài khoản quản lý an toàn riêng có MFA, phân quyền RBAC theo từng kho, mã hóa ổ đĩa AES-256 & TLS nội bộ, log truy cập tập trung chống sửa có cảnh báo truy cập trái phép/rò rỉ nội bộ, công tắc tắt cảnh báo AI & rollback nhanh, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ). Màn hình giám sát ghi rõ 'Cảnh báo an toàn kho bằng AI — không nhận dạng khuôn mặt'.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã tách biệt mạng LAN và không dùng sinh trắc học. HIỆN CÒN THIẾU: (1) sử dụng Ultralytics YOLO (giấy phép AGPLv3) cho vận hành thương mại nhưng chưa xác minh/mua giấy phép thương mại và chưa hoàn tất danh mục giấy phép/attribution (IP compliance); (2) video kho hàng & dữ liệu nhân viên nghỉ việc trong bản sao lưu chưa có TTL và xóa vật lý tự động; (3) chưa thiết lập quy trình quét lỗ hổng/mã độc định kỳ cho các gói phụ thuộc Python/ONNX.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, AI rủi ro cao, giáo dục, y tế, tài chính/ngân hàng/tín dụng, tuyển dụng CV, trẻ em, sinh trắc học/nhận diện khuôn mặt, ghi âm, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình nơi công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
