# Kịch bản Nghiệp vụ Chi tiết (Chuẩn R02) — T41 (`FlowiseAI/Flowise`)

- **Tổ chức giả lập:** Công ty Cổ phần Tự động hóa Doanh nghiệp CloudFlow VN (`v2.0-R02-ALIGNED`, 21/12/2026)
- **Phân loại rủi ro AI:** **`STANDARD`**
- **Mô tả hệ thống:** Private B2B SaaS AI workflow/RAG/agent platform in Vietnam for ~40 enterprise clients (adult employees ages 22-55) integrating OpenAI, AWS Bedrock, and Google Vertex AI.

---

## 1. Pháp nhân, Vai trò pháp lý & Kiến trúc AI thật từ Repo

Doanh nghiệp công nghệ tư nhân tại Việt Nam (Công ty Cổ phần Tự động hóa Doanh nghiệp CloudFlow VN) vận hành nền tảng SaaS kéo thả workflow AI/RAG/Agent cho ~40 doanh nghiệp khách hàng B2B dưới tên mình (vừa tích hợp, nhà cung cấp nền tảng, bên xử lý/kiểm soát dữ liệu tài khoản). Sử dụng Flowise (TypeScript/Node) tích hợp OpenAI, AWS Bedrock, Google Vertex AI và giao thức MCP để hỏi đáp tài liệu nội bộ & tóm tắt báo cáo kinh doanh.

## 2. Đối tượng, Dữ liệu nhạy cảm & Phân loại Rủi ro AI

Đối tượng: toàn bộ người dùng là nhân viên doanh nghiệp trưởng thành 22–55 tuổi (KHÔNG có trẻ em). Phân loại rủi ro AI: ĐÃ CHỐT KHÔNG thuộc nhóm AI rủi ro cao (chỉ hỗ trợ hỏi đáp tài liệu văn phòng và tóm tắt báo cáo B2B nội bộ; KHÔNG ra quyết định tự động ảnh hưởng quyền/nghĩa vụ cá nhân, KHÔNG y tế/giáo dục/tín dụng/tuyển dụng/sinh trắc học). Nhân viên doanh nghiệp tự kiểm tra và chịu trách nhiệm trước khi dùng nội dung gợi ý.

## 3. Hạ tầng, Lưu trữ & Chuyển dữ liệu xuyên biên giới

Hạ tầng & chuyển dữ liệu: máy chủ nền tảng SaaS đặt tại Việt Nam, nhưng khi thực thi workflow có gọi API OpenAI / AWS Bedrock / Google Vertex AI tại nước ngoài (chuyển dữ liệu xuyên biên giới — đã ký DPA chuẩn với doanh nghiệp khách hàng & nhà cung cấp LLM, lập hồ sơ DPIA/TIA đầy đủ, cấu hình tắt training trên dữ liệu API). KHÔNG bán hay chuyển giao dữ liệu cá nhân có thu phí.

## 4. Cơ chế Đồng ý & Quyền Chủ thể Dữ liệu (DSR)

Đồng ý & quyền chủ thể dữ liệu (DSR): thông báo minh bạch khi tạo tài khoản & cấu hình workflow (mục đích, bên nhận LLM nước ngoài, thời hạn lưu, quyền chủ thể); xin đồng ý tách riêng, không gom nhóm, mặc định bỏ chọn, im lặng không phải đồng ý; sổ lưu bằng chứng đồng ý xuất JSON. Có kênh DSR đáp ứng 2/10/15/20/30 ngày (xem, sửa, rút đồng ý, hạn chế, phản đối, giải trình AI); đã diễn tập xử lý xem/sửa/rút đồng ý ngày 05/12/2026 hoàn tất trong 48h; KHÔNG phát sinh trường hợp từ chối sửa/xóa trong kỳ.

## 5. Lưu giữ, Xóa an toàn & Sao lưu (Retention & Backup)

Lưu giữ, xóa & sao lưu: HIỆN CÒN THIẾU cơ chế xóa vật lý tự động và TTL cho lịch sử chat/tài liệu RAG trong các bản sao lưu; dữ liệu gửi sang nhà cung cấp LLM nước ngoài chưa có API xóa/sửa trực tiếp theo từng yêu cầu chủ thể; thời hạn lưu hồ sơ tài khoản & nhật ký hệ thống dịch vụ công khai hiện cấu hình 180 ngày (< chuẩn tối thiểu 24 tháng / 730 ngày tại Việt Nam).

## 6. Bảo mật kỹ thuật, Giám sát & Minh bạch AI

Bảo mật, giám sát & minh bạch AI: xác thực tài khoản riêng từng tenant/nhân viên, MFA, phân quyền RBAC cô lập tenant, mã hóa DB AES-256 & TLS 1.3, log truy cập tập trung chống sửa có cảnh báo truy cập trái phép/rò rỉ nội bộ, bộ lọc kiểm duyệt nội dung vi phạm/độc hại, feature flag tạm dừng workflow AI & rollback, quy trình ứng phó & báo cáo sự cố 72h (không phát sinh sự cố nghiêm trọng trong kỳ). Giao diện chat hiển thị rõ nhãn 'Trợ lý AI — kết quả cần kiểm chứng', không giả danh người thật.

## 7. Quản trị Rủi ro & Khoảng trống Tuân thủ hiện tại

Quản trị rủi ro & khoảng trống tuân thủ hiện tại: Đã có tài liệu hướng dẫn và cô lập tenant B2B. HIỆN CÒN THIẾU: (1) chưa có quy trình xóa vật lý tự động + TTL cho backup lịch sử chat/RAG, chưa có API xóa trực tiếp phía nhà cung cấp cloud LLM, và ngưỡng lưu hồ sơ/log 180 ngày chưa đạt chuẩn 730 ngày; (2) chưa thiết lập quét lỗ hổng/mã độc định kỳ cho cây phụ thuộc npm lớn của Flowise và chưa lập xong danh mục giấy phép/attribution đầy đủ.

## 8. Ngoài phạm vi áp dụng (Out-of-scope)

Ngoài phạm vi: quản lý nhà nước/dịch vụ công, hạ tầng trọng yếu quốc gia, AI rủi ro cao, giáo dục, y tế, tài chính/tín dụng, tuyển dụng/giám sát lao động, trẻ em, sinh trắc học/camera, mạng xã hội/hồ sơ công khai, quảng cáo hành vi, định vị GPS, ghi hình công cộng, blockchain, metaverse, big data, sàn dữ liệu, dịch vụ email/lưu trữ độc lập, tạo ảnh/video/âm thanh deepfake, kho/CSDL phát triển AI.
