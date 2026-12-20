# Báo cáo tổng hợp 10 repo mới (Phase 1 + Phase 2) — Batch 2

- **Ngày hoàn thành:** 2026-12-20
- **Danh sách 10 repo:** `T02, T05, T07 (thay T10 rỗng), T12 (thay T13 template rỗng), T18, T42, T26, T41, T48, T50`
- **Mục tiêu:** Kiểm thử độ phủ Phase 1 (scanner) và Phase 2 (rule selection) trên **các lĩnh vực rủi ro cao** (`7/10` repo **HIGH-RISK AI**: giáo dục, tín dụng, tuyển dụng, chấm công 1:N, y tế, xe tự hành), đa stack (**TypeScript/Node** `Flowise`, `exam-proctoring`), và **pipeline dữ liệu huấn luyện** (`img2dataset`).
- **Ground Truth:** **10/10 repo có `0` rule `?` (UNKNOWN)**, bối cảnh nghiệp vụ giả lập riêng gắn với code thật (`docs/ground-truth/<ID>_business_context.md`).
- **Độ ổn định live Phase 2:** **`0` shard fail trên cả 10/10 repo (`failedShards = []`)**.

## 1. Kết quả Phase 1 — Repository Scanner (`10/10` Repo-level TP)

| Repo | Lĩnh vực | `TP / FP / FN` | Precision | Recall | F1 |
| :---: | :--- | :---: | :---: | :---: | :---: |
| **T02** | Education / Proctoring | `2 / 0 / 1` | 100.0% | 66.7% | **80.0%** |
| **T05** | Education / Grading | `1 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T07** | Credit / Finance (thay T10) | `5 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T12** | Employment / ATS (thay T13) | `5 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T18** | Biometric / Attendance | `1 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T42** | Medical AI | `293 / 65 / 5` | 81.8% | 98.3% | **89.3%** |
| **T26** | Autonomous Transport | `5 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T41** | Agentic / GenAI (TS/JS) | `252 / 188 / 65` | 57.3% | 79.5% | **66.6%** |
| **T48** | Training Data Pipeline | `2 / 0 / 0` | 100.0% | 100.0% | **100.0%** |
| **T50** | Vision / Video Analytics | `141 / 60 / 0` | 70.1% | 100.0% | **82.5%** |
| **Trung bình (Macro 10 repo)** | `10/10` TP cấp repo | — | **90.9%** | **94.4%** | **91.8%** |

### Phát hiện kỹ thuật thật từ Phase 1 Batch 2
1. **`T02` (`WebCam.jsx`):** Scanner bỏ sót `@tensorflow-models/coco-ssd` trong file JSX (`FN=1`) → nên bổ sung pattern `@tensorflow-models/` cho JS/TS/JSX.
2. **`T41` (`FlowiseAI/Flowise` — TS/JS monorepo):** Precision còn `57.3%` do `*.credential.ts` (khai báo API key tích hợp bên thứ ba) kích hoạt nhầm; FN ở các file cache/tracer `@langchain`.
3. **Thay thế repo rỗng trung thực:** `T10` chỉ có 1 file `LICENSE` → thay bằng `T07`; `T13` chỉ là React Router template → thay bằng `T12` (cùng lĩnh vực).

## 2. Kết quả Phase 2 — Rule Selection (`194` rules / `192` unique slugs, `0` `?`)

| Repo | Rủi ro | GT (`1-0`/`1-1`/`0`/`?`) | Macro-F1 | Accuracy | Recall (APP) | Precision (APP) | Haiku NA Prec | P1 NA Prec | Opus Esc | Thời gian |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **T02** | `HIGH` | `22/107/65/0` | **84.5%** | 86.5% | 91.4% | 88.6% | 88.1% | 90.9% | 27/194 (13.9%) | 413.6s |
| **T05** | `HIGH` | `16/90/88/0` | **84.9%** | 84.9% | 81.9% | 89.6% | 82.9% | 87.3% | 17/194 (8.8%) | 457.5s |
| **T07** | `HIGH` | `20/97/77/0` | **86.2%** | 87.0% | 91.4% | 87.6% | 88.9% | 93.3% | 15/194 (7.7%) | 410.9s |
| **T12** | `HIGH` | `24/101/69/0` | **83.7%** | 84.9% | 86.3% | 89.9% | 77.1% | 83.7% | 16/194 (8.2%) | 469.7s |
| **T18** | `HIGH` | `23/88/83/0` | **84.9%** | 84.9% | 78.2% | 94.5% | 77.6% | 78.1% | 29/194 (14.9%) | 487.4s |
| **T42** | `HIGH` | `14/95/85/0` | **84.8%** | 84.9% | 82.4% | 89.9% | 82.8% | 81.8% | 25/194 (12.9%) | 550.5s |
| **T26** | `HIGH` | `15/96/83/0` | **82.2%** | 82.3% | 79.1% | 88.8% | 76.5% | 78.0% | 19/194 (9.8%) | 559.2s |
| **T41** | `STD` | `15/94/85/0` | **84.4%** | 84.9% | 91.7% | 83.2% | 86.4% | 92.3% | 20/194 (10.3%) | 709.1s |
| **T48** | `STD` | `11/82/101/0` | **81.7%** | 81.8% | 78.3% | 82.8% | 83.3% | 91.9% | 21/194 (10.8%) | 515.0s |
| **T50** | `STD` | `13/80/101/0` | **84.0%** | 84.4% | 72.8% | 93.1% | 81.1% | 84.4% | 8/194 (4.1%) | 1076.7s |
| **Trung bình Batch 2 (10 repo)** | `7` HIGH / `3` STD | `0` `?` trên 10/10 | **84.1%** | **84.6%** | **83.3%** | **88.8%** | **82.5%** | **86.2%** | **19.7/194 (10.2%)** | **565.0s** |

## 3. So sánh trực tiếp Batch 2 (`7` HIGH-RISK) vs Batch 1 (`T31–T40`)

| Chỉ số | Batch 1 (`T31–T40`) | Batch 2 (`10 repo mới`) | Nhận xét |
| :--- | :---: | :---: | :--- |
| **Phase 1 Macro-F1** | `80.5%` | **`91.8%`** | `6/10` repo đạt **`100.0%` F1**; TS/JS monorepo (`Flowise`) cần lọc `*.credential.ts` |
| **Phase 2 Macro-F1** | `82.9%` | **`84.1%`** | **Tăng +1.2 pp** ngay cả khi có `7/10` repo **HIGH-RISK** |
| **Phase 2 Accuracy** | `83.3%` | **`84.6%`** | Ổn định ~84% trên cả 20 repo |
| **Phase 2 Precision (APP)** | `74.5%` | **`88.8%`** | **Tăng +14.3 pp** (ít FP hơn nhiều ở các repo HIGH-RISK) |
| **Phase 2 Recall (APP)** | `92.5%` | **`83.3%`** | Giảm nhẹ do các repo nội bộ/B2B bị Haiku lọc sớm hơn (`check-child-*`, `check-content-*`) |
| **Opus Escalation** | `6.6%` (`12.8/194`) | **`10.2%` (`19.7/194`)** | Vẫn tiết kiệm ~90% số rule so với chạy thẳng Opus |

## 4. Artefacts
- Phase 1 GT: `docs/ground-truth/{T02,T05,T07,T12,T18,T42,T26,T41,T48,T50}_ground_truth.md`
- Business Context giả lập: `docs/ground-truth/{T02,T05,T07,T12,T18,T42,T26,T41,T48,T50}_business_context.md`
- Phase 2 GT (`0` `?`): `docs/ground-truth/{T02,T05,T07,T12,T18,T42,T26,T41,T48,T50}_legal_rules_ground_truth.md`
- Phase 2 Live Checkpoints: `docs/eval-checkpoints/{T02,T05,T07,T12,T18,T42,T26,T41,T48,T50}/phase2_compact_live/`
