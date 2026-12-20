# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T48 (`rom1504/img2dataset`)

- **Tổ chức giả lập:** Trung tâm Dữ liệu Thị giác AI Việt Data (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`STANDARD`**
- **Mô tả hệ thống:** Private on-prem AI training dataset pipeline in Vietnam using img2dataset to collect public web images, blur faces/sensitive regions, and package TFRecord/WebDataset archives.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp công nghệ tư nhân tại Việt Nam (Trung tâm Dữ liệu Thị giác AI Việt Data, 14 kỹ sư dữ liệu) vận hành pipeline `img2dataset` dưới tên mình để thu thập, tiền xử lý và đóng gói bộ dữ liệu huấn luyện thị giác AI (TFRecord / WebDataset) cung cấp cho nhóm nghiên cứu và đối tác AI trong nước (vừa phát triển pipeline, nhà quản trị kho dữ liệu phát triển AI, bên kiểm soát & xử lý dữ liệu). Pipeline tải ảnh từ tập URL công khai trên Internet (LAION/CC/MSCOCO), chạy bước làm mờ vùng nhạy cảm (`blurrer.py`) trước khi đóng gói.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Phân loại rủi ro AI: ĐÃ CHỐT KHÔNG thuộc nhóm AI rủi ro cao (chỉ là pipeline tạo bộ dữ liệu huấn luyện, không trực tiếp ra quyết định tự động đối với con người). KÍCH HOẠT vai trò tổ chức quản lý, vận hành kho/CSDL phục vụ phát triển AI. Vì một số ảnh công khai có thể chứa khuôn mặt ngẫu nhiên nên vẫn được quản lý là có xử lý dữ liệu cá nhân (ưu tiên làm mờ khuôn mặt và loại bỏ ảnh nhạy cảm/trẻ em).

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: máy chủ xử lý và kho lưu trữ đặt 100% tại Việt Nam (on-prem tại Đà Nẵng; KHÔNG thuê cloud nước ngoài, KHÔNG chuyển dữ liệu cá nhân ra nước ngoài, KHÔNG mở cổng dịch vụ công cộng cho người dùng cuối, KHÔNG tương tác trực tiếp với người dùng cuối). Đã lập hồ sơ DPIA cho hoạt động thu thập & làm mờ ảnh công khai.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): công bố trang thông báo công khai về hoạt động thu thập/xử lý dữ liệu huấn luyện, cơ chế tôn trọng `robots.txt`/opt-out và kênh tiếp nhận yêu cầu gỡ bỏ/quyền chủ thể (đáp ứng 2/10/15/20/30 ngày — xem, đính chính, phản đối, hạn chế, yêu cầu gỡ bỏ); đã diễn tập xử lý gỡ bỏ mẫu ảnh trên kho chính ngày 05/12/2026 hoàn tất trong 48h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU quy trình xóa vật lý tự động và TTL cho ảnh nguồn chưa làm mờ trong các bản sao lưu khi nhận yêu cầu gỡ bỏ hoặc hết mục đích đóng gói dataset.

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & an toàn kho dữ liệu: máy chủ nội bộ mã hóa ổ đĩa AES-256 & TLS 1.3, tài khoản kỹ sư riêng có MFA, quét lỗ hổng/mã độc định kỳ hàng tuần cho dependencies Python, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ), bộ lọc tự động loại trừ nội dung vi phạm pháp luật & nội dung xâm hại trẻ em. Tuy nhiên, HIỆN CÒN THIẾU phân quyền truy cập chi tiết theo từng bộ dataset, ghi nhật ký truy cập/khai thác dữ liệu đầy đủ và cơ chế kiểm soát mục đích tái sử dụng dữ liệu.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã triển khai `blurrer.py` làm mờ khuôn mặt và quét lỗ hổng định kỳ. HIỆN CÒN THIẾU: (1) quản trị kho dữ liệu phát triển AI chưa hoàn thiện — chưa phân quyền truy cập chi tiết theo từng bộ dataset, chưa ghi đầy đủ nhật ký truy cập/khai thác dữ liệu, chưa áp dụng đầy đủ biện pháp an toàn dữ liệu và kiểm soát khai thác/tái sử dụng dữ liệu; (2) chưa kiểm kê đầy đủ bản quyền/giấy phép (IP compliance) cho các nguồn URL ảnh công khai; (3) bản sao lưu ảnh nguồn chưa có TTL & xóa vật lý tự động khi nhận yêu cầu gỡ bỏ.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, AI rủi ro cao, giáo dục, y tế, tài chính/ngân hàng/tín dụng, tuyển dụng/giám sát lao động, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình công cộng, blockchain, metaverse, sàn dữ liệu cá nhân thương mại, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake.
