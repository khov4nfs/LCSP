# Hướng dẫn cài đặt và chạy demo LCSP

## 1. Phần mềm cần cài trước

| Công cụ | Phiên bản | Ghi chú |
| --- | --- | --- |
| Node.js | 22 trở lên | |
| pnpm | 12.3.4 | `corepack enable` |
| Docker (Engine hoặc Desktop) | bản mới | phải đang chạy |
| uv | 0.10 trở lên | tự cài Python phù hợp |

Máy cần Internet ở lần cài đầu (tải thư viện và Docker image).

## 2. Cài đặt và chạy bằng một lệnh

Tại thư mục `source/`:

```bash
node scripts/demo-up.mjs
```

Script lần lượt: tạo `.env` với khóa bí mật ngẫu nhiên, cài thư viện, khởi tạo PostgreSQL và RabbitMQ bằng Docker, tạo bảng (Prisma migrations), nạp dữ liệu demo và văn bản pháp luật, rồi khởi động hệ thống. Chạy lại script không tạo trùng dữ liệu.

Chỉ cài đặt, chưa khởi động: thêm `--no-start`. Khởi động lại về sau: `pnpm run dev`.

Mở <http://localhost:3000>.

## 3. Cấu hình AI (bắt buộc để chạy đánh giá)

Gói nộp không kèm API key. Trước khi cấu hình, Agent Runtime ghi log lỗi `GET /internal/ai-configuration 503`; đây là trạng thái chờ.

1. Đăng nhập bằng `admin@lcsp.vn`.
2. Mở `http://localhost:3000/admin/ai-configuration`.
3. **Add connection**: chọn nhà cung cấp, nhập endpoint và API key.
4. Thêm model, gán model cho từng agent (Assignments), bấm **Save configuration**.
5. Vào **Legal Sources**, chạy Rule Set Preparation cho `VN-LEGAL-2026-08` để sinh bộ quy tắc đánh giá (có gọi model, tốn phí và thời gian).

Đánh giá repository còn cần khách hàng kết nối tài khoản GitHub/GitLab của chính họ trên giao diện.

## 4. Tài khoản demo

Mật khẩu chung: `Admin@123456`. Chỉ dùng cho môi trường demo cục bộ.

| Vai trò | Email |
| --- | --- |
| ADMIN | `admin@lcsp.vn` |
| CUSTOMER | `customer@lcsp.vn` |
| CUSTOMER (50 tài khoản) | xem `ACCOUNTS.md` trong gói nộp |

Hệ thống chỉ có hai role: `ADMIN` và `CUSTOMER`.

## 5. Cấu hình thành phần

Tất cả nằm trong `.env` ở thư mục gốc (mẫu đầy đủ: `.env.example`).

| Thành phần | Địa chỉ demo | Biến |
| --- | --- | --- |
| Web (Next.js) | `localhost:3000` | `NEXT_PORT` |
| API (NestJS) | `localhost:3001` | `PORT`, `LCSP_API_BASE_URL` |
| Agent Runtime | `localhost:2024` | `LCSP_AGENT_SERVER_URL` |
| PostgreSQL | `postgresql://postgres:postgres@127.0.0.1:5433/lcsp_demo` | `DATABASE_URL` |
| RabbitMQ | `amqp://guest:guest@127.0.0.1:5673` (quản trị: 5674) | `RABBITMQ_URL` |

Token và khóa nội bộ (script tự sinh): `WORKER_API_KEY`, `MFA_SECRET_ENCRYPTION_KEY`, `AUDIT_EXPORT_DOWNLOAD_SIGNING_SECRET`, `WORKER_ENVELOPE_ENCRYPTION_KEY`, `BILLING_ADMISSION_MASTER_KEY`, `AI_CONFIGURATION_ENCRYPTION_KEY`, `GITHUB_CLI_CREDENTIAL_KEK_KEYRING`.

## 6. Dịch vụ bên thứ ba (tùy chọn)

| Dịch vụ | Biến / nơi cấu hình | Không cấu hình thì |
| --- | --- | --- |
| Nhà cung cấp LLM | Admin → AI configuration | không chạy được đánh giá |
| Google OAuth | `OAUTH_GOOGLE_CLIENT_ID`, `OAUTH_GOOGLE_CLIENT_SECRET` | chỉ đăng nhập bằng email |
| SMTP | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | không gửi email |
| SePay | `BILLING_SEPAY_*`, `SEPAY_WEBHOOK_SECRET` | không nạp tiền thật |

## 7. Database

- `database/01-schema.sql`: tạo toàn bộ bảng.
- `database/02-demo-data.sql`: dữ liệu demo.

Hai file dùng để nộp và tham khảo; `demo-up.mjs` đã tự làm việc này. Nếu muốn nạp thủ công vào một database trống (PostgreSQL 16):

```bash
psql "$DATABASE_URL_KHONG_CO_SCHEMA" -v ON_ERROR_STOP=1 -f database/01-schema.sql -f database/02-demo-data.sql
```

Lưu ý: chỉ mục truy xuất văn bản luật (thư mục `.chroma/`) nằm ngoài database, nên cách thủ công cần chạy thêm `node scripts/seed-legal-dev.mjs all`.

## 8. Sự cố thường gặp

| Hiện tượng | Cách xử lý |
| --- | --- |
| Cổng 3000/3001/2024 bị chiếm | tắt tiến trình đang dùng cổng, hoặc đổi `NEXT_PORT` |
| Cổng 5433/5673 bị chiếm | đổi trong `.env`, chạy `docker rm -f lcsp-dev-pg lcsp-dev-rabbitmq` rồi chạy lại |
| Docker không chạy | mở Docker rồi chạy lại script |
| Muốn làm lại từ đầu | `docker rm -f -v lcsp-dev-pg lcsp-dev-rabbitmq`, `docker volume rm lcsp-dev-pg-data`, xóa `.env`, `.chroma` |

Windows: chạy Agent Runtime trong Docker (tự động); macOS và Linux chạy bằng Python trên máy.
