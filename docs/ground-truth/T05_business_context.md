# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T05 (`pragnyamishra/ai-driven-essay-grading-system`)

- **Tổ chức giả lập:** Học viện Ngôn ngữ & Kỹ năng Đại học Phương Đông (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`HIGH-RISK AI`**
- **Mô tả hệ thống:** Internal on-prem Python ML/NLP script used by university lecturers in Vietnam to draft reference scores for adult student essays (ages 18-25).

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Cơ sở giáo dục đại học tư thục tại Việt Nam (Học viện Ngôn ngữ & Kỹ năng Đại học Phương Đông, 12 giảng viên, ~400 bài luận sinh viên/tháng) vận hành nội bộ công cụ chấm điểm tham khảo bài luận văn bản dưới tên mình (vừa tích hợp, nhà cung cấp nội bộ, bên triển khai, bên kiểm soát & xử lý dữ liệu). Chạy script Python nội bộ (`ai_driven_essay_grading_system.py`) dùng `scikit-learn`, `PyTorch` và `Hugging Face Transformers`; KHÔNG mở cổng web công cộng cho sinh viên tự chạy AI, KHÔNG webcam, KHÔNG micro, KHÔNG sinh trắc học.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ sinh viên trưởng thành 18–25 tuổi (KHÔNG có trẻ em/người chưa thành niên). Phân loại rủi ro AI: ĐÃ CHỐT thuộc nhóm AI RỦI RO CAO (AI chấm điểm, đánh giá kết quả học tập của người học). Giảng viên đọc và duyệt 100% bài trước khi công bố điểm chính thức; sinh viên có quyền yêu cầu phúc khảo chấm tay hoàn toàn không dùng AI.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & lưu trữ: chạy 100% on-prem trên máy chủ nội bộ đặt tại Hà Nội (KHÔNG thuê cloud nước ngoài, KHÔNG gọi API LLM ngoài, KHÔNG chuyển dữ liệu ra nước ngoài, KHÔNG bán hay chuyển giao dữ liệu cho bên thứ ba). Đã lập hồ sơ đánh giá tác động xử lý dữ liệu cá nhân (DPIA) cấp học viện.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo rõ trong đề cương môn học trước khi thu bài (mục đích, mã sinh viên, điểm gợi ý AI, thời hạn lưu 30 ngày, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý (sinh viên không đồng ý vẫn nộp bài bình thường và giảng viên chấm thủ công 100%); sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, hạn chế, xóa, giải trình điểm AI); đã diễn tập xử lý xem/sửa/xóa ngày 04/12/2026 hoàn tất trong 24h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: bài luận và file điểm gợi ý xóa vật lý tự động khỏi máy chủ chính và bản sao lưu mã hóa khác vị trí sau 30 ngày kết thúc học kỳ (đã diễn tập khôi phục áp tombstone xóa sạch ngày 04/12/2026). Không cung cấp dịch vụ Internet công cộng nên không chịu ngưỡng lưu hồ sơ dịch vụ công khai.

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: tài khoản giảng viên riêng, MFA, phân quyền RBAC theo khoa, mã hóa ổ đĩa AES-256 & TLS nội bộ, cảnh báo truy cập trái phép & rò rỉ nội bộ, cơ chế kiểm duyệt nội dung vi phạm/độc hại, nút tắt AI (chuyển chấm tay ngay lập tức), quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ). Giao diện bảng điểm ghi rõ 'Điểm gợi ý bởi AI, giảng viên duyệt cuối'.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có quy trình duyệt thủ công và kiểm soát đầu vào. HIỆN CÒN THIẾU: (1) script chỉ xuất kết quả ra file CSV đơn giản, chưa ghi đầy đủ nhật ký hoạt động/suy luận AI và hồ sơ truy vết trách nhiệm giải trình (ai chạy, lúc nào, phiên bản model nào, điểm trước/sau sửa); (2) chưa hoàn tất đánh giá sự phù hợp (conformity assessment), kiểm định thiên lệch/sai số và quản trị chất lượng dữ liệu trên tập bài luận tiếng Việt; (3) chưa thiết lập quét lỗ hổng/mã độc định kỳ cho các gói Python và chưa lập danh mục giấy phép/attribution đầy đủ cho pretrained model & thư viện.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, tài chính/ngân hàng/tín dụng, y tế, tuyển dụng/quản lý lao động, trẻ em, mạng xã hội, quảng cáo hành vi, định vị GPS, ghi hình công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
