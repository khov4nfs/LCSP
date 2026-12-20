# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T42 (`Project-MONAI/MONAI`)

- **Tổ chức giả lập:** Bệnh viện Đa khoa Quốc tế Tâm An (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Internal on-prem medical imaging segmentation support tool using MONAI/PyTorch in a private hospital in Vietnam for radiologists reviewing adult CT/MRI scans.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Bệnh viện đa khoa tư nhân tại Việt Nam (Bệnh viện Đa khoa Quốc tế Tâm An, khoa Chẩn đoán hình ảnh, 15 bác sĩ, ~800 ca chụp CT/MRI/tháng) vận hành nội bộ công cụ hỗ trợ phân vùng tổn thương y khoa dưới tên mình (vừa tích hợp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Chạy mô hình `MONAI` / `PyTorch` on-prem trên ảnh DICOM đã bóc tách thông tin định danh trực tiếp trong mạng nội bộ bệnh viện; KHÔNG mở cổng Internet công cộng.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: bệnh nhân trưởng thành khám chuyên khoa (18–80 tuổi, KHÔNG áp dụng cho ca nhi khoa/trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (hỗ trợ chẩn đoán hình ảnh y tế liên quan trực tiếp sức khỏe, tính mạng). Ảnh CT/MRI và hồ sơ bệnh án là dữ liệu sức khỏe nhạy cảm; AI chỉ vẽ vùng gợi ý tham khảo — bác sĩ chẩn đoán hình ảnh duyệt, chỉnh sửa và ký kết luận cuối cùng 100%.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: chạy 100% on-prem trên máy chủ GPU trong mạng LAN cô lập của bệnh viện tại TP.HCM (KHÔNG thuê cloud nước ngoài, KHÔNG gửi ảnh DICOM ra bên ngoài, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu cho bên thứ ba). Đã lập hồ sơ DPIA y tế đầy đủ.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch trên phiếu tiếp nhận chụp chiếu (mục đích dùng AI hỗ trợ bác sĩ đọc phim, quyền từ chối dùng AI mà vẫn chụp và được bác sĩ đọc thủ công bình thường, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm vào giấy cam kết khám chữa bệnh chung, mặc định bỏ chọn, im lặng không phải đồng ý; sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, giải trình kết quả gợi ý AI); đã diễn tập xử lý xem/sửa/rút đồng ý ngày 04/12/2026 hoàn tất trong 24h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: bệnh án chính tuân thủ thời hạn lưu y tế, nhưng HIỆN CÒN THIẾU cơ chế xóa vật lý tự động và TTL cho ảnh CT/MRI tạm và kết quả phân vùng nháp trong các bản sao lưu máy chủ AI khi bệnh nhân rút đồng ý hoặc hết mục đích xử lý.

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: tài khoản bác sĩ riêng, MFA bắt buộc, phân quyền RBAC theo khoa, mã hóa lưu trữ AES-256 & TLS 1.3 nội bộ, quét lỗ hổng/mã độc container & dependencies định kỳ hàng tuần, log truy cập tập trung chống sửa có cảnh báo truy cập trái phép/rò rỉ nội bộ, feature flag tắt lớp phủ AI ngay lập tức & rollback, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố y khoa/an ninh nghiêm trọng trong kỳ). Giao diện PACS ghi rõ 'Kết quả phân vùng gợi ý từ AI — bác sĩ duyệt cuối'.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có quy trình bác sĩ duyệt 2 lớp và kiểm soát bảo mật nội bộ. HIỆN CÒN THIẾU: (1) chưa hoàn tất kiểm định lâm sàng, đánh giá độ tin cậy/an toàn y tế, đánh giá sự phù hợp (conformity assessment) và quản trị chất lượng dữ liệu/thiên lệch trên dân số bệnh nhân Việt Nam; (2) chưa có xóa vật lý tự động + TTL cho ảnh CT/MRI tạm trong bản sao lưu; (3) chưa kiểm kê đầy đủ giấy phép/nguồn gốc các pretrained weights tải từ HuggingFace Hub / URL ngoài.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, giáo dục, tài chính/tín dụng, tuyển dụng/giám sát lao động, trẻ em, sinh trắc học/camera an ninh, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI công khai.
