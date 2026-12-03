# Quản lý AI trên Admin

## Sử dụng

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
