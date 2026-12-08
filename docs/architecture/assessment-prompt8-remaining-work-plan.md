# Prompt 8 — Kế hoạch đóng các việc còn lại

Ngày lập: 29/11/2026. Nguồn thẩm quyền: `docs/product/addendum.md` (G-01..G-07), ADR-028, `assessment-antigravity-work-package-prompts.md` và ma trận `assessment-completion-a1-matrix.md`.

## Phạm vi và trạng thái đầu vào

Prompt 8 đã có pricing, admission, SHADOW settlement, reconciliation/compensation, UI Admin và worker response recovery. Biên lai cục bộ mới nhất: admission E2E **31 pass/1 skip**, settlement SHADOW **17/17**, reconciliation **22/22**, compensation **15/15**, Web BFF/UI reconciliation **10/10**, Assessment **782/782**, bốn suite Python liên quan **47/47**. Các số này là kết quả test, chưa phải nghiệm thu vận hành. `MODEL_USAGE_DEBIT=ON` vẫn bị chặn; không thử cutover hoặc debit trên ví thật.

`.env` cục bộ đang cố ý dùng `MODEL_USAGE_DEBIT=SHADOW` và `PROVIDER_RECONCILIATION_AUTOMATED_RELEASE=ON`. Giữ nguyên cấu hình này. Mỗi test/diễn tập phải khai báo chế độ thực dùng trong biên lai; một ca kiểm tra gate mặc định đóng phải tự đặt `OFF`. Không suy ra từ `.env` rằng G-07 đã được phê duyệt.

`DOMAIN_REJECTED` không thuộc đường triển khai phải đóng trong Prompt 8 hiện tại: chỉ `NOT_EVALUATED` được ghi khi chưa có sự kiện evaluator bền vững gắn physical `invocationId`. Không thêm `NO_PROGRESS` blocker, PBAC, organization, per-assessment allocation hoặc worker API key rotation. Không commit/push/PR nếu chưa được yêu cầu.

## Bảng tiến độ (cập nhật trong lúc thực hiện)

`DONE` chỉ dùng khi có biên lai đáp ứng toàn bộ tiêu chí của đầu việc. `IN PROGRESS` có việc đang làm hoặc chỉ có bằng chứng scoped. `BLOCKED` cần dữ liệu, môi trường hoặc người có thẩm quyền ngoài phiên này.

| Đầu việc | Trạng thái | Bằng chứng / việc kế tiếp |
| --- | --- | --- |
| P8-T1 Worker restart/recovery | **DONE (phạm vi cục bộ đã được chủ dự án chấp thuận)** | Capability, usage, paid response, tool causation và run safety đã chuyển sang NestJS API/PostgreSQL; native Continue + HTTP settlement cùng trace PASS qua ba worker process và ba Docker container riêng; SQLite adapter cô lập dưới `legacy_sqlite/`, 87/87 legacy tests PASS. Secret manager và backup retention của deployment được kiểm tra riêng theo runbook khi triển khai thực tế. |
| P8-T2 Admin browser mutation | **DONE** | `tests/prompt8-admin-reconciliation-browser.mjs` PASS trên Chromium + API/Web + PostgreSQL test: Admin decision, compensation, stale-preview 422, validation, RBAC, correlation/audit, 0 page error. |
| P8-T3 Review cuối | **DONE (lát cắt kỹ thuật)** | Review độc lập phát hiện P2 checkpoint marker, đã RED → fix → GREEN; Python 82/82, API admission 31 pass/1 skip, settlement 20/20, reconciliation/compensation 37/37. Các gate G-01..G-07 giữ trạng thái riêng. |
| G-01 Tariff coverage | **IN PROGRESS** | Giá tham khảo đã ghi; thiếu inventory deployment và Product/Finance duyệt. |
| G-02 Authority binding | **IN PROGRESS** | Có scoped E2E; thiếu threat model và signoff. |
| G-03 Accounting cutover | **IN PROGRESS** | Có service/CLI tests; thiếu dataset đại diện, staging rehearsal và signoff. |
| G-04 Maximum exposure | **IN PROGRESS** | Có RED/GREEN cache-write bound; thiếu provider proof, telemetry soak và policy duyệt. |
| G-05 Pricing publication | **IN PROGRESS** | Có DB constraint/E2E; thiếu emergency rollback rehearsal và signoff. |
| G-06 Provider coverage | **IN PROGRESS** | Có scoped Selected/Full-Source/Root traces; thiếu manifest deployment và live Root trace. |
| G-07 Reconciliation/compensation | **IN PROGRESS** | T1–T2 đã đóng theo phạm vi cục bộ; còn provider evidence authority, SLO và signoff vận hành. |

## Đợt 1 — Đóng bằng chứng kỹ thuật còn thiếu

### Cập nhật 29/11: chuyển recovery billing từ SQLite worker sang NestJS

[x] Worker mã hóa capability, usage và paid response trước khi gửi tới `POST /internal/billing/recovery/operate`; NestJS lưu ciphertext trong PostgreSQL và kiểm tra admission/invocation/run. Tool causation chỉ lưu các ID. Mặc định worker dùng API store, không cần file SQLite recovery cho đường billing này. Khóa giải mã vẫn nằm phía worker; NestJS không nhận plaintext token hoặc câu trả lời.

[x] Test trực tiếp trên PostgreSQL test với ba Python process độc lập: ghi trước consume, đọc ở process mới, xác nhận terminal replay, không có local SQLite và không có plaintext trong các hàng recovery. API từ chối sai worker key, sai invocation, ghi đè response và CAS cũ. RED→GREEN bổ sung: cấm xóa capability khi admission còn `IN_FLIGHT`.

[x] **Đã kiểm chứng mã nguồn**: native LangGraph Continue qua API store sau khi thay worker process, HTTP settlement trên cùng trace và 0 redispatch; SQLite telemetry/local admission đã tách sang `legacy_sqlite/`, database testing cũ đã xóa theo xác nhận của chủ dự án. Xem runbook và biên lai trong [plan M3](assessment-billing-sqlite-to-nestjs-plan.md).

[x] **Docker cục bộ**: image worker build từ `Dockerfile.dev`; ba lần `docker run --rm` có cidfile khác nhau, cùng NestJS HTTP/PostgreSQL test và không có worker recovery volume; native Continue + settlement E2E PASS.

[x] **Đã đóng phạm vi P8-T1 cục bộ theo quyết định của chủ dự án.** Khi triển khai staging/production, xác nhận secret manager giữ active/retired key, worker truy cập NestJS lúc khởi động và backup/retention/restore drill của ciphertext PostgreSQL theo runbook. Docker cục bộ không tự chứng minh cấu hình deployment.

Kế hoạch chuyển tiếp telemetry và hạn mức local sang NestJS theo từng bước M1–M3: [assessment-billing-sqlite-to-nestjs-plan.md](assessment-billing-sqlite-to-nestjs-plan.md). **M1 DONE, M2 DONE, M3 DONE theo phạm vi cục bộ đã được chủ dự án chấp thuận.** Giới hạn hậu provider-response trước durable ACK đã được chấp nhận và ghi rõ trong M1B; không mô tả đây là tự khôi phục 100%.

### P8-T1 — Diễn tập worker restart và response recovery

**Tiến độ:** [x] **DONE** — process-restart focused 3/3: (1) process 1 lưu encrypted response/usage, process 2 settlement, replay đúng answer và 0 provider redispatch; không thấy plaintext trong SQLite main/WAL/SHM; (2) consumed admission không có response/usage chuyển `OUTCOME_UNKNOWN` và giữ envelope; (3) crash sau ghi encrypted response nhưng trước usage commit cũng chuyển `OUTCOME_UNKNOWN`, giữ response pending và không giả lập terminal receipt. Ca (3) là fail-closed có chủ ý và vẫn cần quy trình đối soát, không được quảng bá là tự khôi phục answer. Test startup thiếu khóa cũng được cô lập khỏi `.env` cục bộ và đạt 1/1, không đổi production.

[x] **DONE** — diễn tập HTTP/PostgreSQL test riêng cho nhánh unknown: process 1 ghi envelope, process 2 dùng `WorkerApiClient` thật gọi API `127.0.0.1:3415`; cancel trả 409 `BILLING_ADMISSION_ALREADY_IN_FLIGHT`, settle trả `OUTCOME_UNKNOWN`, `slotReleased=false`; DB xác nhận admission `OUTCOME_UNKNOWN`, exposure `5000000`, case `OPEN`, envelope vẫn còn. Admission fixture dùng `debitMode=OFF`, không có debit. File SQLite test trong `/tmp` đã xóa sau kiểm chứng.

[x] **DONE** — paid-answer HTTP/PostgreSQL handoff: `billing-settlement.e2e-spec.ts` mở NestJS HTTP trên database test `assessment_prompt8_test`; worker process 1 nhận/consume admission, ghi response và usage mã hóa rồi thoát; process 2 gọi `/internal/billing/usage/settle`, nhận `SETTLED` replay và phục hồi đúng answer, 0 provider redispatch. PostgreSQL có đúng 1 `ModelUsageReceipt`, `calculatedMicrocredits=51`, `debitedMicrocredits=0`, không có debit ledger. Toàn settlement suite 20/20 PASS với `MODEL_USAGE_DEBIT=SHADOW` do test tự đặt.

[x] **DONE** — LangGraph Continue qua worker process restart trên PostgreSQL test: process 1 tạo native checkpoint dừng trước model và ghi encrypted response gắn task ID; process 2 settle bằng startup recovery rồi Continue cùng thread, 0 provider calls; process 3 đọc lại native checkpoint thấy đúng answer. Encrypted response row xóa sau `MeasuredPostgresSaver.put_writes` thành công. Test `test_paid_response_continues_native_graph_after_worker_process_restart` PASS, hai suite response/checkpoint 26/26 sau T3. Đây là diễn tập **process restart trên cùng filesystem test**, chưa chứng minh container replacement/deployment restart.

[x] **DONE** — phát hiện cleanup chỉ so sánh message serialization đúng từng byte; LangGraph tự cấp `message.id` khi provider không có, khiến row bị giữ dù checkpoint đã ghi. RED test còn 1 row; fix chỉ bỏ qua ID mới này khi bản gốc không có ID, vẫn buộc khớp run/task/invocation/content/usage/tool calls. Test riêng giữ row nếu provider ID gốc bị đổi. T3 phát hiện thêm marker thực tế nằm ở `response_metadata`, trong khi cleanup đọc `additional_kwargs`; reproducer RED chứng minh row còn lại, fix và GREEN hai suite 26/26. `git diff --check` và business-doc check sạch.

[x] **DONE** — kiểm tra backup/snapshot bằng SQLite backup API: sau khi xóa active row, bản backup chụp trước đó vẫn có 1 encrypted row (không chứa plaintext). Đây là bằng chứng **không được gọi `DELETE` là secure erasure**. Startup purge xóa row quá TTL trong active DB; backup không tự bị ảnh hưởng. Repo không có deployment manifest xác nhận `WORKER_RECOVERY_DB_PATH` nằm trên volume bền vững, chính sách backup loại trừ/TTL, key rotation và lịch purge của worker chạy lâu.

[x] **DONE theo phạm vi cục bộ chủ dự án chấp thuận (30/11/2026)**: diễn tập thay ba Docker container riêng, Continue cùng native PostgreSQL checkpoint và HTTP settlement đã PASS; không cần giữ SQLite worker volume. Secret manager và backup/restore policy của staging/production vẫn phải được xác nhận khi triển khai thật theo runbook M3, nhưng không còn là blocker của P8-T1 trong kế hoạch này.

- **Làm:** Trên worker + PostgreSQL/SQLite test riêng, chạy một physical model call có admission và response đã mã hóa; dừng process tại hai điểm: sau ghi response trước settlement, và sau settlement trước checkpoint. Khởi động process mới, chạy recovery và Continue cùng run/checkpoint. Thử thêm nhánh `OUTCOME_UNKNOWN` không có usage evidence.
- **Kiểm tra:** Mỗi nhánh chỉ có một provider dispatch; sau terminal settlement có một receipt/ledger outcome hợp lệ, replay trả đúng response cũ; nhánh unknown giữ slot và envelope. Xóa response chỉ sau checkpoint acknowledgement đúng invocation. Kiểm tra SQLite chính cùng WAL/SHM và mô tả giới hạn xóa trên backup/snapshot.
- **Bàn giao:** script/test có thể chạy lại, log đã khử bí mật, bảng state trước/sau restart, receipt và ghi chú retention/backup. Không gọi đây là secure erasure nếu chưa có bằng chứng ở tầng storage/backup.
- **Phụ thuộc:** môi trường test có DB riêng, khóa mã hóa test, route/model script không gọi provider thật. **Chủ kỹ thuật:** Worker + QA. Góp bằng chứng cho G-06/G-07.

### P8-T2 — Kiểm chứng browser thật cho Admin reconciliation

**Tiến độ:** [x] **DONE** — trên database test `lcsp_assessment_browser` tại `127.0.0.1:55490`, Chromium Playwright cục bộ đăng nhập Admin, mở queue/detail và gửi `MAINTAIN_EXPOSURE`; browser không có page error hoặc HTTP lỗi trên flow. PostgreSQL xác nhận case `EVIDENCE_PENDING`, version `2`, admission vẫn `DISPATCH_UNKNOWN`, exposure vẫn `5000000`, một decision receipt và một AuditEvent. Customer bị chuyển khỏi trang Admin về `/workspace`. Lần đầu fixture chạy `apps/api/dist` cũ nên route mới trả 404; build lại API rồi chạy lại đã thành công.

[x] **DONE** — fixture debit lịch sử `ON` chỉ tồn tại trong database test: Admin UI bồi hoàn `4000000` microcredits từ trần `10000000`, UI refresh còn `6000000`; hai tab cùng giữ preview cũ, tab thứ nhất bồi hoàn thêm `4000000`, tab thứ hai bị API từ chối HTTP 422 khi số còn lại là `2000000`; chỉ hai ledger bồi hoàn được ghi, ví test là `98000000`. Form chặn tại client số `2000001` với 0 POST. Lượt bồi hoàn `1000000` có cùng correlation ID `prompt8-browser-correlation-20261129` trong AuditEvent authorization và `billing.debit.compensated`. Browser không có page error; ảnh fixture tạm tại `/tmp/lcsp-prompt8-admin-compensation.png`. Trường hợp này là **stale compensation preview**, vì API decision hiện không nhận `expectedVersion` từ UI; không gọi sai là “stale version” của decision.

[x] **DONE** — kịch bản tái chạy nằm tại `tests/prompt8-admin-reconciliation-browser.mjs`; chạy sau khi khởi động `tests/assessment-browser-stack.mjs` với `LCSP_TEST_PG_PORT=55490` và Next cục bộ với `LCSP_API_BASE_URL=http://127.0.0.1:3415`, `NEXT_DIST_DIR=.next/prompt8-browser`, port `3416`. Script tự chặn mọi DB ngoài `127.0.0.1:55490/lcsp_assessment_browser`, tạo fixture ngẫu nhiên, kiểm tra DB/audit và xuất ảnh test tạm tại `/tmp/lcsp-prompt8-admin-reconciliation-browser.png`. Biên lai chạy: `PASS`, ba ledger bồi hoàn tổng `9000000`, Customer redirect, 0 page error. **P8-T2 tổng: DONE.**

- **Làm:** Dựng API/Web với tài khoản Admin và case/receipt/debit giả trên DB test riêng. Mở `/admin/model-reconciliation` bằng browser thật; xem queue/detail; thử quyết định case và compensation qua UI với idempotency/version/audit reason. Thử Customer không được truy cập hoặc mutate.
- **Kiểm tra:** UI hiển thị đúng preview và trạng thái sau mutation; request/response BFF ↔ API giữ correlation ID; Admin action ghi AuditEvent và không vượt uncompensated debit; console/network không có lỗi không mong đợi. Ghi cả nhánh validation và stale compensation preview. Không dùng ví/số dư thật.
- **Bàn giao:** kịch bản browser có thể chạy lại, ảnh/video hoặc trace và biên lai DB/audit đã khử dữ liệu nhạy cảm. Nếu Playwright MCP không sẵn có, dùng Playwright local/browser thật và ghi rõ công cụ đã dùng.
- **Phụ thuộc:** fixture case có thẩm quyền phù hợp; các suite API 22/22, compensation 15/15 và Web 10/10 đã GREEN. **Chủ kỹ thuật:** Web + API + QA. Góp bằng chứng cho G-07.

### P8-T3 — Review cuối mã nguồn Prompt 8

**Tiến độ:** **DONE trong phạm vi review kỹ thuật** — hai reviewer độc lập (tài chính/bảo mật và recovery/adversarial) đã xem diff; không còn P0/P1/P2 chưa xử lý trong lát cắt thay đổi. Callback muộn hạ `INTEGRITY_REVIEW` xuống `OPEN` đã có RED → fix → GREEN. P2 cleanup đọc sai trường physical marker đã có reproducer RED → fix → GREEN. Fixture admission được cô lập `OFF` khỏi `.env` `SHADOW` sau khi thấy 3 ca RED do cấu hình; không sửa `.env` hay logic production để làm test xanh. Timeout vẫn giữ encrypted response/usage/envelope và slot unresolved theo ADR-028. Kết quả sau bản vá: admission 31 pass/1 skip, settlement 20/20, reconciliation + compensation 37/37, Python recovery/admission 82/82, Web BFF/UI 10/10; type/lint/import/docs/diff checks pass. Architecture check exit 0 với 3 circular warnings tại `compliance-rule-set` ngoài phạm vi. Ma trận review: [assessment-prompt8-t3-review-2026-11-29.md](assessment-prompt8-t3-review-2026-11-29.md).

**Exception register hiện tại:** (1) paid-answer HTTP/PostgreSQL và native graph process restart đã PASS ở các test riêng, nhưng chưa có một trace đơn nhất xuyên cả HTTP settlement và native graph Continue; container replacement với volume recovery thật chưa được chứng minh; (2) backup/snapshot trước cleanup vẫn giữ ciphertext và repo chưa có retention/backup policy hoặc lịch purge của worker chạy lâu; (3) G-01..G-07 thiếu bằng chứng/phê duyệt vận hành như bảng dưới; (4) architecture check có 3 cảnh báo vòng phụ thuộc trong `compliance-rule-set`, không phát sinh từ bản vá Prompt 8. Phán quyết: **READY_FOR_PROMPT_9 cho lát cắt mã nguồn đã review**, **REQUEST_CHANGES cho đóng Prompt 8 toàn phần và bật debit production** cho đến khi T1 vận hành và các gate được nghiệm thu.

- **Làm:** Review diff Assessment/Billing/Worker/Web theo bốn góc: tài chính, BOLA/RBAC, concurrency/replay, lỗi và recovery. Đối chiếu từng ASM finding với assertion và code hiện tại; phân biệt tài liệu lịch sử đã cũ với trạng thái mới. Kiểm tra scope `NOT_EVALUATED` và accepted design.
- **Kiểm tra:** P0/P1/P2 mới phải có reproducer RED → fix → GREEN hoặc quyết định loại khỏi phạm vi có căn cứ; chạy lại suite bị ảnh hưởng, type/lint/docs/import/architecture/diff checks. Cảnh báo architecture ngoài scope được ghi riêng, không giấu trong số pass.
- **Bàn giao:** ma trận finding → file:line → test → trạng thái; exception register và phán quyết kỹ thuật `READY_FOR_PROMPT_9` hoặc `REQUEST_CHANGES`. Không tự đánh dấu gate vận hành GREEN.
- **Phụ thuộc:** T1–T2 xong. **Chủ kỹ thuật:** Security + independent code/edge/adversarial review + QA.

## Đợt 2 — Bằng chứng cho từng enablement gate

Những công việc sau có thể chuẩn bị song song sau T1–T3. Chỉ người chịu trách nhiệm trong addendum mới phê duyệt GREEN; test fixture không thay cho dữ liệu vận hành hoặc chữ ký phê duyệt.

### G-01 — Tariff coverage và giá được duyệt

1. Chụp inventory route/model/bucket thực sự bật ở môi trường định triển khai; xuất report resolution `EXACT_MODEL → PROVIDER_DEFAULT → GLOBAL_DEFAULT` tại thời điểm UTC xác định. Model không có ACTIVE coverage phải fail closed.
2. Gắn nguồn giá provider, giả định FX/infra/markup **1,2 chỉ để soạn bảng giá**, bảng giá microcredits đã duyệt và thời hạn hiệu lực; thử rollback/supersede tariff mà không sửa snapshot lịch sử.
3. **Đóng khi:** coverage 100% route bật, có biên bản Product + Finance và rollback plan. Thiếu approval hoặc route nào không có giá: OPEN. Không dùng FX/markup trong runtime settlement.

### G-02 — Ràng buộc thẩm quyền

1. Lập threat model ngắn cho admission → consume → settlement → reconciliation: owner, wallet, assessment/run/lease, resolved model, tariff snapshot, capability và receipt.
2. Chạy/viết E2E tấn công đổi từng ID, replay payload, mass assignment, stale version và BOLA; xác nhận không có ledger/receipt sai chủ thể hoặc lộ capability.
3. **Đóng khi:** Engineering + Security ký trên test receipt và threat model, mọi rebind bị từ chối đúng envelope. Lỗi mới theo TDD RED-first.

### G-03 — Cutover đơn vị kế toán

1. Dùng dataset test đại diện có ví v1/v2, top-up, debit, compensation, số dư âm và reservation; chạy service backfill toàn bộ, reconcile legacy ↔ microcredits, cutover và rollback đủ điều kiện. Ghi số dòng, chênh lệch và exception register.
2. Chứng minh mixed-unit writers bị fence; rollback từ chối microcredit-only activity hoặc parity không thể phục hồi. CLI cutover hiện chỉ chấp nhận đích `127.0.0.1:5432/lcsp_local`; không nới guard hoặc chạy CLI ghi trên `lcsp_local` để lấy biên lai test. Muốn diễn tập chính CLI trên staging phải thiết kế allowlist đích staging được phê duyệt, có RED test sai target và chốt no-write-before-guard, rồi review riêng.
3. **Đóng khi:** Data/Engineering + Finance duyệt báo cáo đối soát bằng 0 chênh lệch không giải thích được và runbook rollback.

### G-04 — Maximum exposure và telemetry

1. Với **mỗi provider route được bật**, xác minh từ adapter/provider rằng hard input/output bounds thực sự bao trùm cache read/write và reasoning như phép tính hiện tại giả định; route không chứng minh được phải chặn hoặc có policy riêng trước khi được tính là covered. Thêm boundary/property tests theo bucket và rate policy đã duyệt.
2. Thu cùng một cửa sổ SHADOW/pilot: số request admission, từ chối slot, exposure ban đầu, usage thực, over-exposure, unknown outcome và phân bố theo route/policy version. Đối chiếu admission/settlement theo physical invocation, không chỉ tổng assessment.
3. **Đóng khi:** có numeric policy/version, dữ liệu soak đủ đại diện và Product + Finance + Security duyệt exposure rationale. Pilot slot=1 chỉ là guard tạm, không tự chứng minh monetary cap.

### G-05 — Pricing publication

1. Diễn tập publish đồng thời, stale version, idempotent replay, interval overlap/adjacency, supersede tương lai và emergency rollback trên DB test/staging. Kiểm tra DB constraint, AuditEvent và snapshot bất biến.
2. **Đóng khi:** Finance + Engineering duyệt audit sample, runbook và biên lai rollback không viết lại giá lịch sử.

### G-06 — Bao phủ mọi provider call

1. Chốt deployment manifest và model routes/fallback thực tế; phân loại riêng `decision/gateway.py`/Jev theo deployment và funding authority. Đối chiếu static call sites với runtime trace sync/async/retry/fallback/preparation/localization/Assessment Root.
2. Chạy một Root trace xuyên từ claim + repository hydration thật qua NestJS HTTP/PostgreSQL tới request → consume → provider → settle/recovery. Đối chiếu telemetry để mỗi physical attempt có admission/consume/outcome, không có fallback không quản lý.
3. Dùng kết quả T1 cho startup key validation, retired-key rotation và lost-response recovery. **Đóng khi:** Engineering + QA xác nhận 100% route bật có bằng chứng; fixture hiện tại chỉ là scoped evidence.

### G-07 — Reconciliation và compensation vận hành

1. Thiết lập public-key provider từ keystore/secret authority độc lập, có audit và rotation; tách helper tạo private-key fixture khỏi production runtime. Không dùng `isAudited=true` do test tự cấp làm bằng chứng provider thật.
2. Dùng T1–T2, late receipt/replay/concurrency E2E, đo queue age/SLO và diễn tập case `DISPATCH_UNKNOWN`/`OUTCOME_UNKNOWN` đến terminal decision có evidence thật. Kiểm tra compensation không vượt debit còn lại và mọi mutation có audit/idempotency.
3. **Đóng khi:** Billing Operations + Finance + QA duyệt runbook, SLO, evidence-chain và retention/deletion rehearsal. Nếu provider không cung cấp log độc lập đủ coverage thì giữ case/slot chưa giải quyết; không tự giải phóng.

## Thứ tự kết thúc và điểm dừng

1. T1 và T2; sau đó T3. Sửa bug cụ thể bằng RED → minimal fix → GREEN; không mở refactor Prompt 9 trong lát cắt này.
2. Thu G-01/G-02/G-03/G-05/G-06/G-07 song song khi fixture và staging đã sẵn sàng; G-04 cần cửa sổ telemetry SHADOW/pilot thực tế. Mỗi gate có receipt, ngoại lệ và tên người phê duyệt.
3. Nếu T3 không còn P0/P1/P2, chốt **Prompt 8 technical** để bắt đầu Prompt 9. Nếu bất kỳ gate vận hành chưa GREEN, giữ production debit disabled và tách rõ trạng thái này khỏi technical completion.
4. Chỉ sau G-01..G-07 cùng GREEN, Product + Finance + Release Authority mới ra quyết định go/no-go cho production debit. Không tự bật `ON`, không cutover ví thật từ kế hoạch này.
