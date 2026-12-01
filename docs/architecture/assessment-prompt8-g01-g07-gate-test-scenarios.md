# Kịch bản kiểm chứng G-01 đến G-07 cho Assessment Prompt 8

Ngày lập: 2026-11-30. Đây là checklist diễn tập và thu thập bằng chứng theo [addendum](../product/addendum.md#seven-enablement-gates). Test xanh chỉ xác nhận hành vi kỹ thuật trong môi trường được thử; mỗi gate còn cần đúng chủ sở hữu ký duyệt và bằng chứng vận hành nêu dưới đây. Không dùng tài liệu này để tự bật debit.

## Điều kiện chung

1. Chạy integration/E2E trên PostgreSQL **test riêng** (`lcsp_api_e2e` hoặc DB có hậu tố `_test`/`_e2e`), không trỏ test reset/truncate vào `lcsp_local` hay dữ liệu thật. Lưu datasource đã che mật khẩu, commit SHA, schema migration version, thời gian UTC và kết quả lệnh trong mỗi biên lai.
2. Trong diễn tập, đặt `MODEL_USAGE_DEBIT=OFF` và `PROVIDER_RECONCILIATION_AUTOMATED_RELEASE=OFF`. Kiểm tra lại hai giá trị từ cấu hình process trước khi chạy. Dùng model/provider giả lập ở các test tự động; chỉ dùng dữ liệu provider thật trong một pilot được phê duyệt riêng.
3. Test API E2E dùng `pnpm --filter @lcsp/api test:e2e`; script này **reset DB test**. Test worker dùng `cd deepagents && uv sync --frozen --extra dev && uv run pytest <file> -q`. Browser dùng `pnpm run test:assessment:e2e` và `CI=1 pnpm run test:billing:e2e` để tránh 5 worker tranh cùng fixture. Lưu exit code và test report, không chỉ chụp dòng `PASS`.
4. Một gate chỉ GREEN khi mọi ca bắt buộc bên dưới đạt, không có ngoại lệ chưa xử lý, đủ bằng chứng vận hành và các chủ sở hữu trong addendum ký duyệt. Nếu không, ghi `PARTIAL`/`BLOCKED` cùng lý do. G-01..G-07 phải cùng GREEN trước khi xem xét `MODEL_USAGE_DEBIT=ON`.

## G-01 — Biểu giá bao phủ toàn bộ model được bật

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G01-A | Xuất runtime route allowlist đang triển khai; với từng provider/model và từng bucket có thể phát sinh, tra assignment ACTIVE tại thời điểm DB UTC và snapshot đã publish. | 100% route tính phí có đúng một giá hợp lệ; bảng đối chiếu ghi cả nguồn `EXACT_MODEL`, `PROVIDER_DEFAULT` hoặc `GLOBAL_DEFAULT`. | Manifest route, ma trận coverage, snapshot ID/effective interval và nguồn giá công khai có ngày truy cập. |
| G01-B | Trong DB test, bỏ assignment của một route được bật rồi xin admission/preview. | Từ chối fail closed; không tự suy giá từ hệ số soạn bảng 1,2 hay chi phí provider. | API E2E `billing-admission.e2e-spec.ts`, `billing-admin-pricing.e2e-spec.ts`, response problem code. |
| G01-C | Soát quy trình thay biểu giá khẩn cấp và giá dự phòng. | Giá mới có hiệu lực theo lịch, lịch sử cũ giữ nguyên; Product và Finance duyệt rate bằng credit trước khi publish. | Bảng giá được ký duyệt và kế hoạch rollback tariff. |

## G-02 — Ràng buộc đúng chủ thể và thẩm quyền

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G02-A | Gửi admission với assessment/run/lease hợp lệ, sau đó thay từng trường owner, wallet, run, lease, provider/model hoặc tariff snapshot bằng giá trị của chủ thể khác. | Mọi biến thể bị từ chối trước provider dispatch; không cấp capability mới. | `billing-admission.e2e-spec.ts`, contract tests và DB row diff. |
| G02-B | Replay request/consume/settle với cùng idempotency key nhưng payload hoặc worker context khác. | Replay giống hệt trả cùng kết quả; payload khác trả conflict/forbidden, không tạo debit/receipt thứ hai. | `billing-settlement.e2e-spec.ts`, `billing-debit-phase-d.e2e-spec.ts` và audit trail. |
| G02-C | Gửi field lạ, thiếu capability hoặc gọi route nội bộ bằng Customer/Admin. | 4xx theo Result Envelope/RFC 7807; không lộ secret, dữ liệu ví hoặc stack trace. | BOLA/mass assignment tests và threat-model signoff của Engineering + Security. |

## G-03 — Cutover đơn vị kế toán

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G03-A | Chạy backfill và đối soát trên **bản sao DB test** có ví v1/v2, top-up, ledger, reservation và số dư lẻ microcredit; chạy nhiều batch (>500). | Mọi ví đối soát chính xác; số hàng chưa xử lý bằng 0; lỗi/stall cho exit code khác 0; top-up không hạ version. | `billing-gate03-cutover.red.spec.ts`, CLI tests, report từng ví và exception register. |
| G03-B | Diễn tập cutover ví còn reservation và rollback ví có fractional microcredit hoặc giao dịch chỉ ghi microcredit. | Cutover/rollback bị từ chối an toàn; không xóa reservation hoặc ép số dư cho khớp. | Test RED/GREEN và DB before/after. |
| G03-C | Diễn tập staging cutover, reconcile, rollback đúng runbook; xác minh mixed-unit write fence. | Không có chênh lệch chưa giải thích; rollback chỉ chạy trên ví đạt parity. | Biên lai staging và Data/Engineering + Finance duyệt. Không chạy cutover ví thật ở bước này. |

## G-04 — Trần phơi nhiễm mỗi physical invocation

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G04-A | Với từng route/bảng giá được duyệt, thử biên input/output, cache read/write, reasoning và giá bucket cao nhất; tính lại bằng canonical integer calculator. | `initialExposureMicrocredits` bằng bound được duyệt, không nhỏ hơn mọi usage hợp lệ trong giới hạn route. | `billing-admission.e2e-spec.ts` (cache-write), calculator/property tests, bảng semantics token cap theo provider. |
| G04-B | Gửi provider receipt vượt exposure ban đầu hoặc bucket không được định giá. | Giữ chứng cứ, chuyển integrity review/unknown và giữ slot; không âm thầm tăng bound hay settle sai. | `billing-settlement.e2e-spec.ts`, `billing-debit-phase-d.e2e-spec.ts`, case và receipt query. |
| G04-C | Soak pilot trong cửa sổ T với cả tử số/mẫu số từ cùng HTTP metric stream; đo slot rejection, exposure p50/p95/p99, unknown và review. | Báo cáo số liệu thật theo wallet/model, phân biệt `calculated` với `debited`; policy phiên bản có ngưỡng được Product/Finance/Security phê duyệt. | Query/metrics export, sample size, thời gian UTC, policy version và chữ ký duyệt. Không suy cap từ fixture. |

## G-05 — Publish giá và bảo toàn lịch sử

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G05-A | Publish cùng idempotency key hai lần, đổi payload cùng key, và publish cạnh tranh. | Replay an toàn; payload khác 409; đúng một snapshot/audit event cho lần publish thành công. | `billing-admin-pricing.e2e-spec.ts`, audit event sample. |
| G05-B | Chèn khoảng hiệu lực chồng lấn, sửa/xóa snapshot đã publish, supersede hồi tố. | PostgreSQL và API chặn; truy vấn giá lịch sử không đổi. | Constraint/trigger migration, lỗi DB/HTTP và historical query before/after. |
| G05-C | Diễn tập khẩn cấp bằng assignment mới có hiệu lực từ DB UTC trở đi, rồi tra giá ở trước/sau mốc. | Chuyển giá dự kiến, không viết lại lịch sử; có rollback tariff runbook. | Biên lai staging và Finance + Engineering duyệt. |

## G-06 — Không có đường gọi provider bỏ qua admission

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G06-A | Đối chiếu mọi route triển khai và call site sync/async/retry/fallback/preparation/Assessment Root với [kiểm kê](assessment-g06-provider-call-inventory.md); phân loại riêng decision gateway. | 100% đường gọi có phí đi qua request → consume trước dispatch; route ngoài phạm vi có quyết định tài trợ/loại trừ rõ. | Manifest deployment, static inventory có reviewer và trace ID. |
| G06-B | Chạy selected-rule, full-source và Root qua HTTP NestJS + PostgreSQL test; ép thiếu run/lease, không nhận diện model, lost response và retry vật lý. | Lỗi context/model chặn trước provider; mỗi attempt được cấp admission riêng, không redispatch attempt đã settle. | `billing-admission.e2e-spec.ts`, `test_server_issued_admission.py`, `test_physical_admission_wiring.py`, `test_worker_capability_envelope_recovery.py`. |
| G06-C | Diễn tập worker startup thiếu key, active/retired key rotation, crash trước/sau consume và phục hồi encrypted envelope. | Thiếu key fail closed; capability không ở plaintext; khôi phục không gọi provider lần hai; chỉ xóa sau terminal/checkpoint đúng identity. | Encrypted recovery tests, sample log đã ẩn secret, key-management runbook và shadow telemetry cùng trace. |

## G-07 — Đối soát và bồi hoàn

| Ca | Thao tác | Kết quả cần thấy | Bằng chứng |
| --- | --- | --- | --- |
| G07-A | Tạo `DISPATCH_UNKNOWN`/`OUTCOME_UNKNOWN`, gửi receipt muộn, replay và hai quyết định cạnh tranh. | Slot giữ cho tới kết luận có thẩm quyền; receipt/replay idempotent; case và trạng thái không mất lịch sử. | `billing-reconciliation-case.e2e-spec.ts`, `billing-settlement.e2e-spec.ts`, event/audit query. |
| G07-B | Thử bồi hoàn không có debit gốc, sai actor, sai fingerprint, trùng key và số tiền vượt phần chưa bồi hoàn. | Từ chối không ghi sổ; bồi hoàn hợp lệ không vượt debit còn lại và ghi nguyên tử ledger/wallet/audit/outbox. | `billing-debit-phase-d.e2e-spec.ts`, DB before/after, Finance review. |
| G07-C | Diễn tập mất response/crash với encrypted recovery; kiểm tra queue sau timeout, thao tác Admin và terminal deletion. | Unknown vào hàng chờ, không tự giải phóng nếu chưa có bằng chứng provider độc lập; recovery không redispatch; dữ liệu terminal được xóa theo runbook. | Worker recovery tests, Playwright Admin, queue age/SLO metrics, keystore audit, operations runbook và Billing Ops/Finance/QA ký duyệt. |

## Mẫu biên lai cho mỗi ca

```text
Gate / Case ID:
Commit SHA / migration version / môi trường và DB test (ẩn mật khẩu):
Thời gian UTC / người thực hiện:
Lệnh hoặc thao tác / fixture và correlation ID:
Expected / actual / exit code:
Đường dẫn test report, log đã ẩn secret, query hoặc ảnh browser:
Ngoại lệ còn mở / chủ sở hữu xử lý:
Reviewer và quyết định PASS, FAIL hoặc BLOCKED:
```

Theo [ledger hiện tại](assessment-prompt8-technical-gate-status.md), không gate nào tự thành GREEN vì một suite unit/E2E đã pass. Đặc biệt G-01, G-03, G-04, G-05 và G-07 cần phê duyệt hoặc bằng chứng staging/pilot; G-06 cần manifest deployment và telemetry. Giữ debit OFF cho tới khi đủ bảy chữ ký nghiệm thu.
