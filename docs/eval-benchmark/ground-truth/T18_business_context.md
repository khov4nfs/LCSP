# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T18 (`themohammed7/VisionTrack-AI-Face-Recognition-Attendance-System`)

- **Tổ chức giả lập:** Công ty Sản xuất Cơ khí Nam Việt (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Internal on-prem factory biometric 1:N face recognition attendance system in Vietnam for 320 adult employees (ages 18-60) with RFID card alternative.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp sản xuất tư nhân tại Việt Nam (Công ty Sản xuất Cơ khí Nam Việt, 320 công nhân và nhân viên văn phòng) vận hành nội bộ hệ thống chấm công nhận diện khuôn mặt tại cổng nhà máy dưới tên mình (vừa tích hợp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Chạy ứng dụng Python nội bộ (`faceapp.py`) dùng OpenCV / face recognition đối chiếu 1:N với gallery khuôn mặt nhân viên để ghi nhận giờ vào/ra ca; KHÔNG mở cổng Internet công cộng, KHÔNG gọi cloud API nước ngoài.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ 320 nhân viên trưởng thành 18–60 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (nhận dạng sinh trắc học khuôn mặt 1:N trong quản lý lao động & chấm công ảnh hưởng trực tiếp tính công/lương). Ảnh khuôn mặt và vector đặc trưng là dữ liệu sinh trắc học nhạy cảm; nhân viên có thể chọn quẹt thẻ từ RFID thay thế hoàn toàn không dùng khuôn mặt, và phòng nhân sự duyệt tay mọi trường hợp lệch chấm công.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: chạy 100% on-prem trong mạng LAN nhà máy tại Bình Dương (KHÔNG cloud nước ngoài, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu cho bên thứ ba). Có biển báo rõ ràng tại cổng chấm công về camera nhận diện khuôn mặt; đã lập hồ sơ DPIA nội bộ.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch bằng văn bản khi tuyển dụng và tại cổng (mục đích chấm công, dữ liệu sinh trắc, thời hạn lưu, quyền chọn thẻ RFID); xin đồng ý tách riêng bằng văn bản/biểu mẫu điện tử, không gom nhóm vào hợp đồng lao động, mặc định bỏ chọn, im lặng không phải đồng ý; sổ lưu bằng chứng đồng ý xuất JSON. Có kênh HR tiếp nhận DSR đúng hạn 2/10/15/20/30 ngày (xem, sửa, rút đồng ý chuyển sang thẻ từ, giải trình kết quả nhận diện); đã diễn tập xử lý rút đồng ý & xem/sửa ngày 04/12/2026 hoàn tất trong 24h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU quy trình tự động xóa ảnh khuôn mặt, vector sinh trắc học và hồ sơ chấm công khi nhân viên nghỉ việc hoặc rút đồng ý (chưa đặt thời hạn lưu lao động chuẩn, chưa có TTL và xóa vật lý tự động trên kho ảnh chính và bản sao lưu).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: máy trạm chấm công đặt trong mạng LAN kín, mã hóa ổ đĩa AES-256, tài khoản quản trị HR riêng có MFA, phân quyền RBAC, nút tắt camera AI chuyển ngay sang thẻ từ, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ). Màn hình cổng ghi rõ 'Chấm công nhận diện khuôn mặt AI — hoặc dùng thẻ RFID'. Tuy nhiên, HIỆN CÒN THIẾU hệ thống giám sát an ninh chủ động, phát hiện xâm nhập/truy cập bất thường vào kho sinh trắc học và cảnh báo sự cố tự động.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có phương án thẻ từ thay thế và đối chiếu thủ công. HIỆN CÒN THIẾU: (1) chưa hoàn tất đánh giá sự phù hợp (conformity assessment), kiểm định sai số FAR/FRR, thiên lệch và quản trị chất lượng dữ liệu ảnh khuôn mặt; (2) chưa có quy trình xóa vật lý tự động hồ sơ nhân viên nghỉ việc/rút đồng ý + TTL backup; (3) chưa triển khai giám sát an ninh kho sinh trắc học, phát hiện xâm nhập/sự cố tự động; (4) chưa quét lỗ hổng/mã độc định kỳ cho dependencies Python/OpenCV và chưa lập danh mục giấy phép/attribution đầy đủ.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, giáo dục, y tế, tài chính/ngân hàng/tín dụng, trẻ em, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình nơi công cộng (chỉ lắp nội bộ cổng nhà máy), blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
