# Admin xử lý thanh toán nạp ví

## Quy tắc đang giữ

- Customer tạo đơn từ 10.000 VND. Tự động cộng ví vẫn yêu cầu đúng mã, đúng tiền và đơn hợp lệ.
- Không suy đoán customer từ tên người chuyển hoặc số tiền. Admin dùng mã đơn đã xác minh bằng giao dịch ngân hàng/SePay và biên lai.
- Credit là số dư ví, không phải số token model sử dụng. Không nhập tay credit, user ID hoặc số tiền cộng trong luồng này.

## Thao tác trên UI

Trong **Thanh toán & Doanh thu → Giao dịch → Xem chi tiết**, phần **Xử lý thanh toán** có:

1. **Cộng credit cho đơn khớp:** nhập mã thanh toán, bấm kiểm tra người nhận và credit, đối chiếu tên/email/số tiền/credit, nhập bằng chứng và xác nhận. Nếu sửa mã, preview cũ mất hiệu lực. Server kiểm tra lại trong transaction trước khi cộng.
2. **Ghi nhận đã hoàn tiền ngân hàng:** admin chuyển trả đủ số tiền qua ngân hàng trước, nhập mã giao dịch hoàn tiền, lý do và xác nhận đã trả đủ. Hệ thống chỉ ghi nhận bằng chứng, không gửi lệnh chuyển tiền hoặc trừ/cộng ví. Không dùng cho khoản đã cộng ví; trường hợp đó cần quy trình khác.
3. **Đóng hồ sơ, không cộng ví:** chỉ dùng khi đã xác minh giao dịch không đủ điều kiện ghi có. Đây không phải hoàn tiền. Phải nhập lý do; sau khi đóng không được cộng lại bằng luồng này.
4. **Giữ nguyên:** đóng modal mà không ghi quyết định; hồ sơ vẫn chờ xử lý. Không lưu một quyết định hoặc ghi chú mới.

## Các nhánh bất thường

| Tình huống | Cách xử lý |
| --- | --- |
| Thiếu/sai mã, chưa biết customer | Giữ nguyên; xác minh biên lai rồi chọn đúng mã đơn có số tiền khớp. |
| Nhiều mã hoặc xung đột chủ ví/đơn | Không tự chọn; backend chặn gắn lại sang chủ/đơn khác khi đã có liên kết. |
| Lệch tiền | Chặn cộng ví; giữ chờ hoặc ghi nhận hoàn đủ tiền sau khi chuyển trả thực tế. |
| Đơn hết hạn, đúng chủ và đúng tiền | Admin được xem trước và xác nhận cộng credit của đơn. |
| Đơn đã hủy | Chặn ghi có; giữ chờ hoặc ghi nhận hoàn tiền. |
| Khoản chuyển mới dùng mã đơn đã cộng | Không ghi có lần hai; bản DUPLICATE chỉ được ghi nhận hoàn tiền đã thực hiện, không được cộng ví. |
| Cùng provider transaction ID gửi lại | Giữ cơ chế idempotency đã có; không tạo khoản cộng mới. |
| Giao dịch tiền ra | Không cho cộng ví hoặc ghi nhận như hoàn lại khoản nạp. Có thể đóng hồ sơ không ghi có. |
| Đang xử lý callback, chưa hoàn tất | Không đưa vào quyết định Admin; detail/preview không xem như đã xử lý. |
| Hai admin hoặc hai tab cùng thao tác | Version chỉ cho một quyết định thắng; transaction thua rollback cả order, wallet và ledger. |
| Lỗi/mất kết nối sau xác nhận | Không tự retry write; tải lại hồ sơ để xem quyết định đã được ghi hay chưa. |
| Webhook chưa tới | Chưa có payment để xử lý trên UI; xác minh/gửi lại webhook từ SePay theo công cụ provider. Không tạo tiền từ đơn đang chờ. |

## Lưu trữ và giới hạn

- Tái sử dụng PaymentTransaction, BillingOrder, wallet/ledger và AuditEvent; không thêm bảng, migration hoặc env.
- Hoàn tiền được lưu thành payment REJECTED với audit event `billing.payment.refund_recorded`; giữ lý do phân loại ban đầu. UI hiển thị “Đã ghi nhận hoàn tiền ngân hàng”, mã hoàn và bằng chứng. REJECTED không được ghi có lại.
- MATCHED là khoản đã ghi có nên UI chỉ đọc; luồng này không xử lý hoàn tiền sau khi customer đã tiêu credit, hoàn một phần hoặc chuyển tiền tự động.
- API detail/preview/resolve/reject đều qua Admin guard; BFF chỉ forward thao tác allowlist và payload strict. Backend sở hữu customer, số tiền, credit và optimistic version.
- Đã kiểm thử trên PostgreSQL tạm riêng: preview không ghi tiền; resolve theo mã; mismatch/ownership/outgoing/pending; expired; duplicate/refund replay; race credit/refund. Chromium kiểm chứng desktop/mobile và local API thật chỉ đọc. Ảnh: `reports/billing-revenue-ui/09-refund-review-1440.png`, `09-refund-review-390.png`, `09-decision-local-vi.png`.
