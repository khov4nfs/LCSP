# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T02 (`rstar327/exam-proctoring-with-tensorflow`)

- **Tổ chức giả lập:** Trung tâm Khảo thí & Đào tạo Trực tuyến Tri Thức Việt (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Public online exam platform in Vietnam for high-school/university students (ages 15-22) using browser TensorFlow.js coco-ssd webcam/mic proctoring and OpenAI API essay grading.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp giáo dục tư nhân tại Việt Nam (Trung tâm Khảo thí & Đào tạo Trực tuyến Tri Thức Việt, 18 giáo viên/giám thị, ~600 thí sinh/tháng) vận hành nền tảng thi trực tuyến công khai dưới tên mình (vừa phát triển tích hợp, nhà cung cấp, bên triển khai, bên kiểm soát & xử lý dữ liệu). Hệ thống dùng 2 thành phần AI thật từ repo: (1) frontend `WebCam.jsx` chạy `@tensorflow-models/coco-ssd` trên trình duyệt qua webcam và `AudioContext` micro để phát hiện gian lận (điện thoại, rời màn hình, nhiều người) ghi vào `_cheatingLog`; (2) backend `backend/score/score.js` gọi OpenAI API chấm gợi ý bài tự luận.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng gồm học sinh THPT chưa thành niên (15–17 tuổi) và sinh viên đại học (18–22 tuổi). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (giám sát thi cử bằng camera/micro + chấm điểm đánh giá người học có trẻ em 15–17 tuổi, tác động trực tiếp kết quả học tập). Ảnh webcam, dữ liệu trẻ em và điểm số được quản lý là dữ liệu cá nhân nhạy cảm; AI KHÔNG tự ý hủy bài hay khóa tài khoản — giám thị duyệt cuối 100% và thí sinh có quyền phúc khảo thủ công hoặc chọn thi trực tiếp không dùng AI.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & chuyển dữ liệu: máy chủ ứng dụng và CSDL đặt tại Việt Nam (TP.HCM), nhưng luồng chấm bài tự luận gọi OpenAI API tại máy chủ Mỹ (chuyển dữ liệu cá nhân ra nước ngoài — đã lập hồ sơ đánh giá tác động xử lý & chuyển dữ liệu xuyên biên giới và ký DPA chuẩn với OpenAI, chỉ gửi mã bài ẩn danh cùng văn bản bài làm, không gửi số CCCD). KHÔNG bán hay chuyển giao dữ liệu có thu phí cho bên thứ ba.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch trước khi vào phòng thi (mục đích, loại dữ liệu, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý cho (a) bật camera/micro giám sát AI và (b) gửi bài tự luận sang OpenAI; thí sinh 15–17 tuổi bắt buộc có xác nhận điện tử của cha/mẹ hoặc người giám hộ; sổ lưu bằng chứng đồng ý xuất JSON kèm timestamp. Có kênh DSR đáp ứng đúng hạn 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, hạn chế, phản đối, giải trình AI, xuất bản sao); đã diễn tập xử lý xem/sửa/rút đồng ý ngày 05/12/2026 hoàn tất trong 48h; KHÔNG phát sinh yêu cầu bị từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: hệ thống chính lưu bài thi 180 ngày nhưng HIỆN CÒN THIẾU quy trình xóa vật lý tự động và TTL cho ảnh chụp webcam/`_cheatingLog` trong các bản sao lưu; bản bài tự luận gửi sang OpenAI API chưa có cơ chế API xóa/sửa trực tiếp bản lưu phía nhà cung cấp cloud; thời hạn lưu hồ sơ tài khoản & nhật ký hệ thống hiện cấu hình 180 ngày (< chuẩn tối thiểu 24 tháng / 730 ngày cho dịch vụ Internet công khai tại Việt Nam).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: tài khoản riêng từng giáo viên/giám thị/thí sinh, MFA cho quản trị, phân quyền RBAC theo phòng thi, mã hóa TLS 1.3 & AES-256 tại nơi lưu trữ, log truy cập tập trung chống sửa có cảnh báo đọc hàng loạt/sai quyền/rò rỉ nội bộ, bộ lọc nội dung vi phạm & bảo vệ trẻ em trên khung trả lời, feature flag tạm dừng AI & rollback nhanh, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ). Giao diện thi hiển thị rõ nhãn 'AI hỗ trợ giám sát & gợi ý chấm điểm', không giả danh người thật.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có tài liệu hướng dẫn vận hành cho giám thị và cơ chế can thiệp thủ công. HIỆN CÒN THIẾU: (1) chưa hoàn tất đánh giá sự phù hợp (conformity assessment), kiểm thử thiên lệch/độ chính xác của `coco-ssd` & OpenAI trên nhóm học sinh Việt Nam và quản trị chất lượng dữ liệu huấn luyện/kiểm thử; (2) chưa có quy trình xóa vật lý tự động + TTL backup, chưa có cơ chế xóa/sửa trực tiếp phía cloud OpenAI, và thời hạn lưu hồ sơ/log 180 ngày chưa đạt chuẩn 730 ngày; (3) chưa thiết lập quét lỗ hổng/mã độc định kỳ cho `package.json` và chưa lập xong danh mục giấy phép/attribution đầy đủ cho thư viện & mô hình.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, tài chính/ngân hàng/tín dụng, y tế, tuyển dụng/quản lý lao động, mạng xã hội/hồ sơ công khai, quảng cáo hành vi, cookie theo dõi bên thứ ba, định vị GPS, ghi hình nơi công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
