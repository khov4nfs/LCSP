# Quản lý AI trên Admin

## Sử dụng

Trang cấu hình tách ba tab Kết nối, Model và Phân công. Chuyển tab giữ nội dung chưa lưu; nút Lưu cấu hình ở cuối form lưu cả ba phần cùng một phiên bản. Mã định danh kỹ thuật mở trong hộp thoại riêng, không đẩy hàng Bật/Streaming hoặc các trường khác. Đây là mã liên kết nội bộ, khác model ID của provider; thường không cần sửa. Các giá trị token có sẵn được giữ nguyên, không tự đặt thêm hạn mức khi thay giao diện.

1. Mở `/admin/ai-configuration` bằng tài khoản Admin. Thêm kết nối HTTPS, giao thức API và key; thêm model rồi chọn model mặc định/role. Lưu toàn bộ cấu hình một lần.
2. Key để trống giữ key đã lưu. Đổi endpoint hoặc giao thức cần nhập lại key. Không có chức năng đọc lại key; nút kiểm tra chỉ GET danh sách model, không gọi inference. HTTP 401 nghĩa là kiểm tra chưa thành công; cần kiểm tra key hoặc khả năng hỗ trợ endpoint của proxy.
3. Mở `/admin/pricing` để tạo/thay giá. Giá nhập là **credits trên 1 triệu token**, tối đa 6 chữ số thập phân. Không nhập USD/VND hoặc hệ số markup vào các ô này. Chọn assignment cùng scope cần thay nếu đang có giá exact-model; có thể áp dụng ngay theo giờ DB hoặc chọn thời điểm tương lai.
4. Lượt gọi mới đọc cấu hình Admin trước admission; model instance đang chạy không bị đổi giữa chừng. Model mới phải có tariff exact/provider/global phù hợp mới được admission ở luồng customer.

## Thiết lập hạ tầng

- Áp dụng migration `20261204010000_admin_ai_configuration` và generate Prisma Client trước khi chạy code mới. Bảng cấu hình AI không nằm trong 9 bảng tiền.
- API cần `AI_CONFIGURATION_ENCRYPTION_KEY`: 32 bytes ngẫu nhiên biểu diễn bằng 64 ký tự hex. Giữ ổn định và bảo quản riêng DB; không nhập giá trị này trên UI hoặc commit vào git.
- Worker dùng `AI_CONFIGURATION_SOURCE=SERVER`, API URL và worker key hạ tầng hiện có. Provider key/model/endpoint được đọc từ NestJS, không từ env/YAML. `FILE` chỉ dành cho bootstrap/kiểm thử legacy đã chọn rõ ràng; nguồn SERVER không tự fallback khi mất kết nối.
- Lần cấu hình đầu tiên, chạy API/Web bằng `pnpm dev:app`, lưu cấu hình trên Admin rồi khởi động worker. Khởi động API trước worker. Launcher local/Docker không cấp encryption master cho worker.
- Admin GET/BFF không trả secret; chỉ worker endpoint `/internal/ai-configuration` được nhận key. Route này không có BFF/browser proxy và response không được cache hoặc ghi unsafe trace.

Chưa có rotation master key, workflow phê duyệt hoặc hệ thống bảng giá thứ hai. Thay API key là thao tác cập nhật kết nối hiện có, không thay giá và không tự chạy assessment.

### Actual model-call diagnostic

In AI Configuration → Models, save configuration before pressing **Test model call / Gọi thử model**. `POST /admin/ai-configuration/models/:id/check` requires Admin RBAC and resolves the enabled model plus encrypted key exclusively from persisted configuration. The BFF accepts only an empty payload and rejects mock-to-live mutations. Unsaved/disabled models cannot be probed from the UI.

The API sends one native non-streaming generation request (Anthropic messages, OpenAI-compatible chat completions, or Google generateContent) with “Reply only OK.” and an output limit of 16 tokens. It has no automatic retry, a 20-second request deadline and a 64-KiB response ceiling. Public-HTTPS validation, DNS pinning and no redirects preserve the existing credential destination boundary. Success requires generated text, not just a 2xx response or a models list. The response exposes only `connected`, `status` and `latencyMs`; provider bodies and keys are discarded. This Admin diagnostic can incur provider charges but does not debit a customer wallet or change prices. A protocol/model rejecting the small request is reported as failure, not silently retried with different parameters.

The older connection check remains a key/models-list check; it is not an inference health guarantee. Chrome fixture tests cover the new model action's dirty-state lock, pending state, success and HTTP 401 failure, without making paid provider calls.
