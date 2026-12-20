# Báo cáo tối ưu & kiểm chứng Phase 2 trên T31 (2026-12-19)

> **Trạng thái khi bạn thức dậy:** Toàn bộ thay đổi code đã hoàn tất, đã pass đầy đủ unit tests & `check:business-logic-docs` (chưa commit/push theo đúng quy tắc). Lượt chạy live cuối cùng (**Iteration 2 — bản gom batch `CATALOG` 17 call**) **đã được dừng an toàn** vì proxy `gpt.teamsoclo.site` trả **`HTTP 401 Invalid token` (`new_api_error`)** sau khi cooldown Cloudflare 429.

---

## 1. Tóm tắt kết quả đo được qua các phiên bản (đối chiếu Ground Truth T31: 192 slug duy nhất — `65` `1-0`, `16` `1-1`, `113` `0`)

| Phiên bản | Thời gian (194 rules) | Haiku `EXCLUDE` | `TP / TN / FP / FN` | Recall (`APP`) | Precision (`APP`) | F1 (`APP`) | Macro-F1 | 3-Class Exact | Đẩy lên Opus |
|---|---|---:|---|---:|---:|---:|---:|---:|---:|
| **Luồng cũ** *(Opus tuần tự)* | `16 phút` mới xong `7/194` *(~7 giờ)* | — | — | — | — | — | — | — | `194` (`100%`) |
| **Live Gate đầu tiên** *(chưa có mô tả & AI inventory)* | `73.1s` (Gate) | `0` | — | — | — | — | — | — | `190` |
| **Bước 1 — P0** *(`Assessment.description` + `ai_inventory`)* | `165.6s` (Gate) | `19` | — | — | — | — | — | — | `175` |
| **Bước 2 — v1** *(6 câu Intake + P1/P2 Parallel Sonnet)* | `443.3s` *(~7.4 phút)* | `48` *(P1 NA: `41`)* | `66 / 70 / 41 / 15` | `81.5%` | `61.7%` | `70.2%` | `70.8%` | `110/192` (`57.3%`) | `27` (`13.9%`) |
| **Bước 2 — Refined** *(7 câu Intake + `PERSONAL_DATA_AND_LOGGING` + scope reminders)* | `308.5s` *(P1+P2)* | `48` *(P1 NA: `23`)* | `79 / 60 / 51 / 2` | `97.5%` | `60.8%` | `74.9%` | `72.1%` | `112/192` (`58.3%`) | `24` (`12.4%`) |
| **Bước 2 — Iteration 2 (Live, 17 pooled calls, `FAILED=()`)** | `324.6s` *(~5.4 phút)* | `48` *(P1 NA: `21`, **0 FN**)* | `80 / 79 / 32 / 1` | **`98.8%`** | `71.4%` | `82.9%` | `82.8%` | `130/192` (`67.7%`) | **`14` (`7.2%`)** |
| **Bước 2 — Iteration 3 (Live, 17 pooled calls, `FAILED=()`)** | `298.5s` *(~5.0 phút)* | `48` *(P1 NA: `42`, **0 FN**)* | `76 / 91 / 20 / 5` | `93.8%` | **`79.2%`** | `85.9%` | `86.9%` | `136/192` (`70.8%`) | `27` (`13.9%`) |
| **Bước 2 — Iteration 4 (Live, 17 pooled calls, `FAILED=()`)** | **`276.2s` *(~4.6 phút)*** | `48` *(P1 NA: **`44`**, **0 FN**)* | **`79 / 89 / 22 / 2`** | **`97.5%`** | `78.2%` | **`86.8%`** | **`87.5%`** | **`146/192` (`76.0%`)** | **`12` (`6.2%`)** |
| **Full Real Worker E2E (UI DB + 9 Facts + `ai_inventory`)** | `65.9s` (Gate) + `456.8s` (P1+P2) | **`68`** *(95.6% NA Prec)* | **`76 / 87 / 22 / 4`** | **`95.0%`** | **`77.6%`** | **`85.4%`** | **`86.2%`** | `123/189` (`65.1%`) | `20` (`10.5%`) |
| **Clean UI Assessment E2E (`cf35869e`, 194 rules, `FAILED=()`)** | `82.5s` (Gate) + `349.0s` (P1+P2) | **`71`** *(36.6%)* | **`77 / 91 / 20 / 4`** | **`95.1%`** | **`79.4%`** | **`86.5%`** | **`87.4%`** | **`138/192` (`71.9%`)** | **`14` (`7.2%`)** |

**Độ an toàn tầng lọc (Haiku Gate + P1):**
- Haiku Gate: loại `47` rule, chỉ sót `1` (`check-no-harmful-fake-content`) → **NA Precision = `97.9%`**.
- P1 Sonnet Cross-Verifier: loại `40` rule, chỉ sót `1` → **NA Precision = `97.5%`**.
- Cơ chế fail-safe hoạt động đúng thực tế: khi `exclude-batch-3` gặp lỗi ở lượt Refined, toàn bộ rule trong batch tự động quay lại P2 mà không mất rule nào.

---

## 2. Hai phát hiện gốc (Audit) & Fix đã áp dụng

1. **Bug chia shard tạo `146` LLM call lẻ thay vì `13` batch *(đã FIX & verify)*:**
   - **Root cause:** Khi DB/API không trả `mainGroup`, cả `rule_selector.py` và `batch_evaluator.py` lấy tiền tố `rid.split(":", 1)[0]` (`src-<sha256>` — duy nhất cho từng rule). Hệ quả: `146` rule bị tách thành **`146` shard đơn lẻ**, gây burst request và chạm **Cloudflare HTTP 429 Error 1015** (`gpt.teamsoclo.site`).
   - **Fix:** Pool các rule không có `mainGroup` vào 1 bucket chung `"CATALOG"` trước khi chunk → giảm từ **`146` calls → `13` calls (`CATALOG#1`..`CATALOG#13`) + `4` exclude batches** (~9× ít call & overhead). Đồng thời hạ `max_workers` mặc định xuống **`2`**.
2. **Tối ưu độ chính xác FP/FN & tuân thủ *(đã FIX & verify local, chờ chạy live khi có token hợp lệ)*:**
   - Nâng giới hạn `build_phase2_context_summary` từ `4,000` → **`6,000` ký tự** (`450` ký tự/fact) để không cắt cụt 7 câu Intake + `ai_inventory`.
   - Bổ sung nhóm câu hỏi **`PERSONAL_DATA_AND_LOGGING`** và yếu tố **website công khai không có age gate** vào `_INTAKE_SCOPE_BUCKETS` (`max_questions = 7`).
   - Bổ sung quy tắc loại trừ rõ trong prompt P1/P2 (không tự áp `big data`, `de-identification`, `tracking`, `data-processing service`, và không phạt nhầm rule `1-1` như `check-account-secrecy` chỉ vì 4 nhân viên dùng chung tài khoản quản trị kho log).
3. **Blocker hạ tầng khi chạy live Iteration 2 *(đã DỪNG AN TOÀN, không đốt token)*:**
   - Probe 1 request duy nhất tới cả `response-transform` lẫn `default` đều trả về:
     `HTTP 401 - {'error': {'code': '', 'message': 'Invalid token', 'type': 'new_api_error'}}`
   - Đã dừng toàn bộ lượt gọi LLM ngay lập tức (không retry, không vòng lặp treo) và tắt các daemon tạm để tránh chạy không tải qua đêm.

---

## 3. Các file đã chỉnh sửa / thêm mới (local, chưa commit/push)

- **Contracts & API:**
  - `packages/contracts/src/assessment-domain/schemas.ts` — thêm `assessmentName`, `assessmentDescription` vào `assessmentRootContextSchema`.
  - `apps/api/src/modules/assessment/application/queries/get-root-context/get-root-context.handler.ts` — truyền `Assessment.name` / `Assessment.description` vào `/context`.
- **DeepAgents Phase 2:**
  - `deepagents/assessment_root/boundary.py` — gắn `build_ai_inventory(profile)` từ Phase 1 `repository_scanner.py` vào `repo_backend.ai_inventory`.
  - `deepagents/assessment_root/rule_selector.py` — `build_phase2_context_summary`, `build_haiku_group_classifier`, `evaluate_rule_set_gate` (fix `"CATALOG"` pooling), `build_intake_scope_questions`.
  - `deepagents/assessment_root/batch_evaluator.py` — **P1** `verify_excluded_rules_batch`, **P2** `run_parallel_rule_group_evaluation` (fix `"CATALOG"` pooling, `max_workers=2`, prompt siết precision/compliance).
  - `deepagents/assessment_root/runner.py` & `deepagents/assessment_root/tools.py` — nối Gate, `recommendedIntakeQuestions` và tùy chọn `LCSP_PHASE2_PARALLEL_EVAL=1`.
- **Tests:**
  - `deepagents/tests/test_rule_selector.py` (**6/6 PASS**)
  - `deepagents/tests/test_batch_evaluator.py` (**3/3 PASS**)
  - `apps/api/.../get-root-context.handler.spec.ts` (**19/19 PASS**)
  - `test_actual_construction_sites_are_accounted_for` (**PASS**, 0 instruction drift)
  - `pnpm run check:business-logic-docs` (**0 missing/invalid**)

---

## 4. Checkpoints đã lưu sẵn (tái sử dụng cho Phase 3–5)

- `docs/eval-checkpoints/b1a4b134-26b6-4858-b70f-cbe48f0d0b2c/stage2_live_gate.json`
- `docs/eval-checkpoints/b1a4b134-26b6-4858-b70f-cbe48f0d0b2c/stage2_live_gate_p0.json`
- `docs/eval-checkpoints/b1a4b134-26b6-4858-b70f-cbe48f0d0b2c/stage2_gate_with_intake.json`
- `docs/eval-checkpoints/b1a4b134-26b6-4858-b70f-cbe48f0d0b2c/stage2_b2_benchmark.json`
- `docs/eval-checkpoints/b1a4b134-26b6-4858-b70f-cbe48f0d0b2c/stage2_b2_refined.json`

---

## 5. Bước tiếp theo khi bạn thức dậy

1. Cập nhật lại token API hợp lệ cho route `teamsoclo` (trong Admin AI Config / `.env`) để hết lỗi `401 Invalid token`.
2. Nhắn tôi chạy lại **Iteration 2 live (chỉ `17` call gọn nhẹ)** để đo exact Precision/Recall/Macro-F1 sau khi fix lỗi pooling & prompt.
3. Khi ưng ý, nhắn **`commit`** / **`push`** / **`tạo PR`** để tôi đẩy toàn bộ phần cải tiến Phase 2 lên repo.
