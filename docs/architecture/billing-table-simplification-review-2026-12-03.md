# Review đơn giản hóa các bảng Billing

Ngày: 2026-12-03. Workspace: `LCSP-worktree`. Phạm vi: schema, caller hiện tại trong API/Python và số dòng local; chưa xóa bảng, sửa production code hoặc chạy migration. Số dòng dưới đây chỉ đại diện `lcsp_local`, không đại diện prod. Baseline Billing unit suites: **36 suites / 157 tests PASS**; đây không phải PostgreSQL migration E2E.

## Kết luận đề xuất

Có thể làm gọn. Không cần thiết kế lại toàn bộ billing: ưu tiên bỏ luồng reservation và pricing snapshot cũ, sau đó cân nhắc gộp hai bảng metadata. Đợt đầu giảm **24 xuống 21 bảng** trong phạm vi kiểm kê; nếu hai đợt gộp sau được duyệt và kiểm chứng thì còn **19**. Đây là số bảng mục tiêu, chưa phải trạng thái đã triển khai.

Giữ luồng chính: **nạp tiền → ledger + wallet → admission → model → usage receipt → ledger + wallet**. Ledger là lịch sử cộng/trừ, wallet là số dư hiện tại. Không thay ledger bằng thao tác sửa trực tiếp số dư ví.

## Những điểm làm hệ thống khó quản lý

1. **Hai thế hệ billing cùng tồn tại.** Schema tại `apps/api/prisma/schema.prisma:1796` đánh dấu reservation và snapshot giá cũ là compatibility/reference-only, nhưng reader, retention và cutover vẫn phải xử lý chúng. Giữ tương thích quá lâu làm người vận hành nhầm giữa allocation và shared wallet.
2. **Usage telemetry và receipt có hai vòng đời.** `LlmUsageEvent` đang phục vụ tracking, báo cáo và các call chưa settle; `ModelUsageReceipt` là kết quả settlement. Chúng không tương đương 1:1: local có 847 events nhưng chỉ 82 receipts. Không thể xóa event table rồi coi receipt thay thế tất cả.
3. **Settlement tự tạo bảng evaluation ngay cả khi chưa có evaluator.** Local có 82 `ModelOutputEvaluation` cho 82 receipts. Trong tìm kiếm source API hiện tại, chỉ thấy Prisma writer trong settlement, chưa thấy consumer đọc/cập nhật qua delegate này. Đây là ứng viên bỏ/gộp, nhưng cần kiểm tra thêm raw SQL, script và giao diện trước migration.
4. **Quản lý một lần dùng hai đơn vị credit.** Trường legacy và microcredits cùng tồn tại khiến phải cutover/đối soát. Hoàn tất migration có thể làm code đơn giản hơn cả việc giảm số bảng. Không bỏ cột cũ trước khi top-up, debit, compensation và reader cùng dùng một nguồn kế toán.

## Quyết định đề xuất cho đủ 24 bảng

| Bảng | Đề xuất | Lý do / điều kiện |
| --- | --- | --- |
| BillingWallet | Giữ | Projection số dư phục vụ admission nhanh. |
| CreditLedgerEntry | Giữ | Một sổ lịch sử cộng/trừ/hoàn credit; nguồn đối soát ví. |
| BillingOrder | Giữ | Ý định mua credit khác với giao dịch ngân hàng nhận được. |
| SePayWebhookEvent | Giữ trước mắt | Chống callback trùng, lưu tiếp nhận; gộp với PaymentTransaction không phải ưu tiên tiết kiệm. |
| PaymentTransaction | Giữ | Thanh toán unmatched vẫn phải tồn tại trước khi ghép đơn. |
| BillingReservation | Bỏ trong đợt 1 | Local 0 dòng; shared wallet không cần giữ tiền theo assessment. Gỡ reader/retention/cutover tương thích trước. |
| BillingReservationInvocationClaim | Bỏ trong đợt 1 | Local 0 dòng; chưa tìm thấy production Prisma caller trực tiếp trong phạm vi quét. Gỡ FK và cleanup fixtures cùng parent reservation. |
| ModelPricingSnapshot | Bỏ trong đợt 1 | Local 0 dòng; chưa tìm thấy production Prisma caller trực tiếp. FK cũ của LlmUsageEvent và payload compatibility cần xử lý; không nhầm với CustomerModelTariffSnapshot đang dùng. |
| RuntimeModelPolicySnapshot | Gộp ở đợt 2, sau kiểm chứng | Local 2 dòng; writer đang hoạt động. Có thể lưu policy version/provider/model/effectiveAt bất biến trực tiếp trên usage event, bỏ join snapshot riêng nếu không mất lịch sử. |
| LlmUsageEvent | Giữ | Local 847 dòng; nhiều reader Assessment/tracking/export và preparation đang sử dụng. Là telemetry, không được làm nguồn debit thứ hai. |
| CustomerModelTariffDraft | Giữ | Cho sửa giá trước publish, không làm thay đổi lịch sử. |
| CustomerModelTariffSnapshot | Giữ | Giá bất biến được admission ghim. |
| CustomerModelTariffAssignment | Giữ | Khoảng hiệu lực, fallback và supersede; gộp tùy tiện sẽ làm sửa snapshot lịch sử. |
| BillableInvocationAdmission | Giữ | Quyền thực thi, slot, model/price authority và chống retry tính phí lần hai. |
| ModelUsageReceipt | Giữ | Usage được settle và số tiền thực trừ; khác telemetry. |
| ModelOutputEvaluation | Gộp hoặc bỏ ở đợt 3 | Local 82 dòng; feature đánh giá output từng được hoãn. Nếu cần verdict độc lập, dùng record đánh giá ngoài settlement hoặc field nullable có audit; không lấy COMPLETED làm DOMAIN_ACCEPTED. |
| RunSafetyBudget | Giữ trước mắt | Local 0 dòng không chứng minh chết; service còn caller và state machine. Không đổi chính sách safety chỉ để bớt bảng. |
| RunSafetyAttempt | Giữ trước mắt | Service đang đọc/ghi attempts. Chưa chứng minh admission thay được cumulative-budget semantics. |
| WorkerRecoveryArtifact | Giữ | Local 167 dòng; dữ liệu mã hóa phục hồi capability/usage/response sau crash. Cần kiểm tra retention thay vì xóa cơ chế recovery. |
| WorkerToolCallCausation | Giữ | Local 224 dòng; writer và reader trong recovery service, liên kết tool call với physical invocation. |
| PlatformSponsorshipPolicySnapshot | Giữ | Phân biệt call hệ thống chịu phí với call trừ ví customer. |
| BillingReconciliationCase | Giữ | Local 3 hồ sơ đang cần xử lý; không được xóa để mở slot. |
| BillingReconciliationDecisionReceipt | Giữ | Local 0 dòng nhưng handler Admin đang sử dụng để replay quyết định/idempotency. |
| ProviderLogArtifact | Giữ trước mắt | Local 0 dòng nhưng luồng đối soát thủ công cũng dùng bằng chứng này; automated release OFF không khiến bảng vô dụng. |

## Kế hoạch gọn để triển khai

### Đợt 1 — Bỏ 3 bảng compatibility cũ

- [ ] Inventory chính xác mọi reader, writer, raw SQL, script, hợp đồng, FK và migration trigger của 3 bảng trên toàn repo.
- [ ] Dừng/loại bỏ endpoint và kernel reservation cũ còn được expose; xác nhận worker chỉ dùng server admission hiện hành.
- [ ] Viết test hành vi shared-wallet không cần reservation, top-up/debit/retry và delete assessment không lệ thuộc bảng cũ; test migration có lịch sử và rollback trước khi sửa code.
- [ ] Gỡ compatibility port/reader: PrismaBillingTransaction, assessment billing retention, cutover; chuyển giá telemetry cũ thành dữ liệu lịch sử nếu có trên deployment đích.
- [ ] Tạo migration bỏ FK/cột tham chiếu cũ rồi drop 3 bảng. Không xóa hay sửa migration lịch sử đã áp dụng.
- [ ] Chạy migration trên DB test riêng với dữ liệu representative, scoped Billing + Assessment retention/cutover tests, typecheck, lint và business docs. Không dùng test cleanup trên lcsp_local.

### Đợt 2 — Gộp runtime policy vào usage event

- [ ] Chứng minh usage event giữ đủ version/provider/model/effectiveAt và không mất ràng buộc version → identity.
- [ ] Backfill từ 2 snapshot local và dữ liệu deployment khác, chuyển writer/reader, bỏ FK và table sau kiểm chứng.

### Đợt 3 — Bỏ allocation evaluation bắt buộc khi settle

- [ ] Rà consumer của verdict trong toàn repo và contract trước khi chốt bỏ hay gộp.
- [ ] Nếu feature chưa sử dụng: dừng tạo record NOT_EVALUATED riêng, bảo toàn receipt và lịch sử verdict có bằng chứng nếu tồn tại.
- [ ] Chuyển test atomic settlement và migration theo thiết kế mới; không sửa expectation tài chính để làm test xanh.

## Bằng chứng source chính

- `apps/api/src/modules/billing/infrastructure/persistence/prisma-billing-transaction.ts:152`: reservation vẫn có reader/update; `:340` trở đi: usage event writer và runtime-policy ensure.
- `apps/api/src/modules/assessment/infrastructure/billing/prisma-assessment-billing-retention.ts:38`: reservation retention; `:68`: usage unlink khi delete.
- `apps/api/src/modules/billing/application/shared/billing-usage.kernel.ts:319`: runtime policy được ensure khi nhận telemetry.
- `apps/api/src/modules/billing/application/shared/usage-analytics.reader.ts:101`, Assessment detail/tracking/export loaders: usage event vẫn có consumer.
- `apps/api/src/modules/billing/application/commands/settle-billable-invocation-usage/settle-billable-invocation-usage.handler.ts:1048`: tạo ModelOutputEvaluation khi settle.
- `apps/api/src/modules/billing/application/shared/worker-recovery-artifact.service.ts:76`: tạo causation; `:88`: đọc causation.
- `apps/api/src/modules/billing/application/commands/decide-billing-reconciliation-case/decide-billing-reconciliation-case.handler.ts`: quyết định đối soát đọc provider artifact, ghi decision receipt và audit.

## Giới hạn và trạng thái

Đây là đề xuất review source và inventory local, **chưa nghiệm thu xóa bảng**. Không suy diễn bảng trống là không còn dùng, không khẳng định không có consumer ngoài repository. Chưa kiểm kê counts trên prod trong review này. Không có schema/production change, migration, commit hoặc push phát sinh từ review. Các thay đổi local-debit và context optimization có sẵn vẫn được bảo toàn.
