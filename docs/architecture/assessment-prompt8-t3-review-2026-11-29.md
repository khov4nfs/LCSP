# Prompt 8 T3 — Review cuối lát cắt mã nguồn

Ngày: 29/11/2026. Phạm vi: diff Assessment/Billing/Worker/Web hiện tại cùng các suite liên quan; đây không phải chứng nhận vận hành G-01..G-07 hoặc review lại toàn bộ finding lịch sử ASM.

## Kết luận

**DONE — READY_FOR_PROMPT_9 trong phạm vi mã nguồn đã review.** Hai reviewer độc lập kiểm tra tài chính/bảo mật và recovery/adversarial. Một P2 mới được tái hiện bằng RED test, vá tối thiểu, rồi xác nhận GREEN. Không còn P0/P1/P2 được xác nhận trong lát cắt này. Prompt 8 toàn phần vẫn chưa đóng vì T1 cần bằng chứng deployment/backup/retention và G-01..G-07 chưa được phê duyệt. Không suy ra quyền bật `MODEL_USAGE_DEBIT=ON`.

## Ma trận phát hiện, mã nguồn và kiểm thử

| Phát hiện / bất biến | Mã nguồn | Test và trạng thái |
| --- | --- | --- |
| Callback muộn không được hạ hồ sơ `INTEGRITY_REVIEW` về `OPEN` | `apps/api/src/modules/billing/application/commands/settle-billable-invocation-usage/settle-billable-invocation-usage.handler.ts` | `apps/api/test/billing-settlement.e2e-spec.ts:1112` (`RED Test 2E2`), RED → GREEN; cả suite 20/20. |
| P2: dọn encrypted response sau checkpoint phải đọc physical marker đúng trường do middleware ghi | `deepagents/middleware/usage_metering.py:1534`; `deepagents/tools/common/capabilities/agent_runtime/root_capacity.py:184` | `deepagents/tests/test_model_response_checkpoint_ack.py:67` dùng chính `_stamp_physical_invocation_id`; RED (row còn) → GREEN (row xóa). Hai suite response/checkpoint 26/26. |
| Admission test phải dùng `OFF` bất kể `.env` cục bộ đang `SHADOW` | `apps/api/test/billing-admission.e2e-spec.ts:89` | Trước sửa 3 ca fail do fixture kế thừa `.env`; sau sửa 31 pass/1 skip. `.env` không đổi. |
| Timeout/unknown không tạo terminal receipt giả, vẫn giữ envelope và slot | `deepagents/middleware/usage_metering.py`; `deepagents/middleware/capability_recovery.py` | Hai test sync/async đã có; bộ Python liên quan 82/82. |
| Admin decision/compensation và phân quyền | `apps/api/src/modules/billing/presentation/http/billing-admin-reconciliation.controller.ts`; Web BFF/UI | Reconciliation + compensation E2E 37/37; Web BFF/UI 10/10; browser mutation T2 có biên lai riêng trong plan. |

## Root cause

`UsageMeteringMiddleware._stamp_physical_invocation_id()` ghi `_lcsp_physical_invocation_id` vào `AIMessage.response_metadata`. `MeasuredPostgresSaver._delete_checkpointed_model_response()` lại tìm marker trong `additional_kwargs`. Các fixture cũ tự đặt marker vào `additional_kwargs`, nên test không phản ánh đường production. Checkpoint thành công nhưng encrypted response row còn trong SQLite đến TTL. Vấn đề này không gây gọi provider lần hai trong test đã chạy, nhưng kéo dài thời gian lưu dữ liệu.

Suite admission kế thừa `MODEL_USAGE_DEBIT=SHADOW` từ `.env` trong khi assertions yêu cầu authority `OFF`; kết quả RED ở 3 ca là sai lệch fixture, không phải lỗi admission production.

## Fix

Cleanup đọc `response_metadata` cùng nơi middleware ghi marker; test tái hiện gọi production stamp, và các fixture checkpoint được chỉnh về trường thực tế. Suite admission đặt `OFF` trước khi Nest module khởi tạo rồi khôi phục biến môi trường sau suite. Bài học và checklist chống lệch trường marker đã được lưu trong `.agents/memory/lessons-learned.md` và `deepagents/AGENTS.md`.

## Biên lai và ngoại lệ

- Python 5 suite recovery/admission/replay trên PostgreSQL test: **82/82 pass** sau bản vá cuối. Hai suite response/checkpoint: **26/26 pass**.
- NestJS admission: **31 pass, 1 skip**; settlement: **20/20 pass**; reconciliation + compensation: **37/37 pass**. Web BFF/UI: **10/10 pass**.
- API typecheck, scoped ESLint, import policy, business-doc check, contract literal check và `git diff --check`: pass. Architecture check exit 0; còn 3 circular warnings `compliance-rule-set` ngoài Prompt 8.
- Paid-answer HTTP/PostgreSQL và native LangGraph Continue qua process restart đều đã pass, nhưng ở **hai bài diễn tập riêng**. Chưa có một trace duy nhất xuyên cả hai. Chưa có diễn tập thay container với volume/backup chính thức. Backup SQLite chụp trước cleanup vẫn chứa ciphertext; thiếu manifest retention/purge và lịch key retirement.
- `.env` cục bộ được giữ nguyên (`SHADOW`, provider reconciliation `ON`). Các test tự cô lập chế độ của mình. Không cutover/debit ví thật, không commit/push/PR.
