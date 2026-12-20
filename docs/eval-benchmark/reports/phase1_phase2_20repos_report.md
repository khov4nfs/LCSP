# Báo cáo Tổng hợp Đánh giá 20 Repositories — Phase 1 (Quét Repo) & Phase 2 (Quét Rule)

- **Ngày tổng hợp:** 2026-12-20
- **Phạm vi:** **20 repositories** (Batch 1: `T31–T40` + Batch 2: `T02, T05, T07*, T12*, T18, T26, T41, T42, T48, T50`)
  - *Ghi chú:* `T10` chỉ có 1 file `LICENSE` (rỗng) → thay bằng `T07` cùng lĩnh vực Credit/Finance; `T13` là React Router starter template không có AI → thay bằng `T12` cùng lĩnh vực Employment/ATS.
- **Độ phủ hệ thống:** 19 repo CÓ AI + 1 repo KHÔNG AI (`T32`); 7 repo **HIGH-RISK AI** + 13 repo **STD**; đa stack (`Python`, `TypeScript/Node`, `JavaScript/React`, `PHP`, `C++/ONNX`).
- **Trạng thái Ground Truth & Runtime:** **20/20 repo đạt `0` rule `?` (UNKNOWN)** và **`0` shard fail (`failedShards = []`)**.

---

## Tổng quan 2 Module trên toàn bộ 20 Repositories

| Chỉ số | Batch 1 (`T31–T40`) | Batch 2 (`10 repo mới`) | **Tổng hợp 20 Repo** |
| :--- | :---: | :---: | :---: |
| **Module 1 (Phase 1) — Repo-level AI Detection** | `10/10` (`100.0%`) | `10/10` (`100.0%`) | **`20/20` (`100.0%`)** |
| **Module 1 (Phase 1) — Macro-Precision** | `78.1%` | `90.9%` | **`84.5%`** |
| **Module 1 (Phase 1) — Macro-Recall** | `84.4%` | `94.4%` | **`89.4%`** |
| **Module 1 (Phase 1) — Macro-F1** | `80.5%` | `91.8%` | **`86.2%`** |
| **Module 2 (Phase 2) — Macro-F1** | `82.9%` | `84.1%` | **`83.5%`** |
| **Module 2 (Phase 2) — Accuracy** | `83.3%` | `84.6%` | **`84.0%`** |
| **Module 2 (Phase 2) — Recall (`APPLICABLE`)** | `92.5%` | `83.3%` | **`87.9%`** |
| **Module 2 (Phase 2) — Precision (`APPLICABLE`)** | `74.5%` | `88.8%` | **`81.7%`** |
| **Module 2 (Phase 2) — Haiku Gate `NA Prec`** | `94.5%` | `82.5%` | **`88.5%`** |
| **Module 2 (Phase 2) — P1 Cross-Verifier `NA Prec`** | `97.1%` | `86.2%` | **`91.7%`** |
| **Module 2 (Phase 2) — `escalatedToOpus`** | `12.8/194` (`6.6%`) | `19.7/194` (`10.2%`) | **`16.3/194` (`8.4%`)** |
| **Module 2 (Phase 2) — Thời gian TB / repo** | `550.0s` | `565.0s` | **`557.5s` (~9.3 phút)** |
| **Module 2 (Phase 2) — `failedShards`** | `0/10` | `0/10` | **`0/20`** |

---

## PHẦN A — MODULE 1: QUÉT REPO (Phase 1 — `repository_scanner.py`)

- **Cơ chế:** 100% deterministic (phân tích tĩnh, manifest, mô hình trọng số, lan truyền import 1-hop — **0 LLM, 0 token**).
- **Nhiệm vụ:** Tạo bản đồ AI hạt giống (`ai_inventory` + `format_ai_inventory_compact` ≤ 1.500 ký tự) cấp cho Phase 2 & Phase 3.

### Bảng chi tiết 20 Repo — Module 1 (Phase 1)

| Batch | ID | Repository | Lĩnh vực | `TP / FP` *(hoặc `FN`)* | Precision | Recall | **F1** |
| :---: | :---: | :--- | :--- | :---: | :---: | :---: | :---: |
| B1 | **T31** | `tkhudson/AI-Powered-Customer-Support-Chatbot` | Customer Support Chatbot | `TP=5, FP=0` (`5/6` GT) | 100.0% | 83.3% | **90.9%** |
| B1 | **T32** | `fosys/pub-psychotest` *(No-AI)* | Psychometric (PHP) | `TP=0, FP=0` (`0/0` GT) | 100.0% | 100.0% | **100.0%** |
| B1 | **T33** | `bhavyagirugu08/Insurance-Fraud-Detection-system-` | Insurance Fraud ML | `TP=2, FP=0` (`2/2` GT) | 100.0% | 100.0% | **100.0%** |
| B1 | **T34** | `hacksider/Deep-Live-Cam` | Synthetic Media / Deepfake | `TP=13, FP=9` (`7/9` GT) | 59.1% | 77.8% | **67.2%** |
| B1 | **T35** | `facefusion/facefusion` | Synthetic Media / Deepfake | `TP=16, FP=9` (`7/10` GT) | 64.0% | 70.0% | **66.9%** |
| B1 | **T36** | `myshell-ai/OpenVoice` | Voice Cloning | `TP=11, FP=3` (`11/11` GT) | 78.6% | 100.0% | **88.0%** |
| B1 | **T37** | `ageitgey/face_recognition` | Biometric 1:1 | `TP=5, FP=0` (`5/5` GT) | 100.0% | 100.0% | **100.0%** |
| B1 | **T38** | `serengil/deepface` | Biometric 1:1 | `TP=90, FP=14` (`7/8` GT) | 86.5% | 87.5% | **87.0%** |
| B1 | **T39** | `deepinsight/insightface` | Biometric R&D | `TP=233, FP=121` (`7/7` GT) | 65.8% | 100.0% | **79.4%** |
| B1 | **T40** | `langgenius/dify` | Agentic / RAG (Plugin RPC) | `TP=6, FP=16` (`2/8` GT) | 27.3% | 25.0% | **26.1%** |
| B2 | **T02** | `rstar327/exam-proctoring-with-tensorflow` | Education / Proctoring | `TP=2, FP=0, FN=1` | 100.0% | 66.7% | **80.0%** |
| B2 | **T05** | `pragnyamishra/ai-driven-essay-grading-system` | Education / Grading | `TP=1, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T07** | `Kowshik-18/credit_score_engine` *(thay T10)* | Credit / Finance | `TP=5, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T12** | `AI-Resume-Filtering/AI-Powered-Resume-Filtering...` *(thay T13)* | Employment / ATS | `TP=5, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T18** | `themohammed7/VisionTrack-AI-Face-Recognition...` | Biometric / Attendance 1:N | `TP=1, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T42** | `Project-MONAI/MONAI` | Medical AI | `TP=293, FP=65, FN=5` | 81.8% | 98.3% | **89.3%** |
| B2 | **T26** | `commaai/openpilot` | Autonomous Transport | `TP=5, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T41** | `FlowiseAI/Flowise` | Agentic / GenAI (TS/JS) | `TP=252, FP=188, FN=65` | 57.3% | 79.5% | **66.6%** |
| B2 | **T48** | `rom1504/img2dataset` | Training Data Pipeline | `TP=2, FP=0, FN=0` | 100.0% | 100.0% | **100.0%** |
| B2 | **T50** | `ultralytics/ultralytics` | Vision / Video Analytics | `TP=141, FP=60, FN=0` | 70.1% | 100.0% | **82.5%** |
| **TB** | **20 Repo** | **Repo-level: `20/20` (`100.0%`)** | `9/20` repo đạt **100% F1** | — | **84.5%** | **89.4%** | **86.2%** |

### Điểm mạnh & điểm cần cải thiện — Module 1
- **Điểm mạnh:** Phát hiện **100% (`20/20`)** đúng cấp repo Có/Không AI (gồm cả `T32` No-AI không bị FP); **9/20 repo đạt 100.0% F1**; bắt tốt cả REST call không qua SDK (`T12` OpenAI Embeddings, `T31` aiService) và model weights `.onnx` (`T26`).
- **3 điểm cải thiện cụ thể cho bản nâng cấp tới:**
  1. Bổ sung pattern `@tensorflow-models/` cho JS/TS/JSX (`T02/WebCam.jsx` bị FN).
  2. Giảm nhiễu các file khai báo credential (`*.credential.ts`) trên TS/JS monorepo (`T41` Flowise).
  3. Chấp nhận giới hạn tĩnh của kiến trúc plugin RPC (`T40` Dify) — đã bàn giao đủ 22 file hạt giống để Phase 3 DeepAgent tự lần rộng trong sandbox.

---

## PHẦN B — MODULE 2: QUÉT RULE (Phase 2 — `rule_selector.py` + `batch_evaluator.py`)

- **Cơ chế:** 3 tầng: `Haiku Group Gate` (lọc nhanh `EXCLUDE`) → `P1 Sonnet Cross-Verifier` (kiểm tra chéo `EXCLUDE`, chỉ chốt `NOT_APPLICABLE` khi `confirmed=true`) → `P2 Parallel Sonnet` (đánh giá song song các nhóm `INCLUDE`/`UNKNOWN`, chỉ đẩy ca thật sự khó sang Opus).
- **Dữ liệu đánh giá:** `194` AssessmentRules thật từ `lcsp_local` (`192` unique slugs khi đối chiếu GT), dùng `aiInventory` thật từ Module 1 + bối cảnh nghiệp vụ factual (không nhúng verdict).

### Bảng chi tiết 20 Repo — Module 2 (Phase 2)

| Batch | ID | Rủi ro | GT (`1-0`/`1-1`/`0`/`?`) | **Macro-F1** | Accuracy | Recall (APP) | Precision (APP) | Haiku NA Prec | P1 NA Prec | Opus Esc | Thời gian |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| B1 | **T31** | `STD` | `65/16/113/0` | **81.7%** | 81.8% | 93.8% | 71.4% | 98.0% | 100.0% | 16/194 (8.2%) | 565.5s |
| B1 | **T32** | `STD` | `10/45/139/0` | **90.6%** | 92.2% | 90.7% | 83.1% | 96.9% | 97.7% | 3/194 (1.5%) | 491.0s |
| B1 | **T33** | `STD` | `7/63/124/0` | **79.6%** | 80.2% | 88.4% | 67.0% | 92.5% | 94.4% | 5/194 (2.6%) | 506.1s |
| B1 | **T34** | `STD` | `6/71/117/0` | **77.1%** | 77.1% | 93.4% | 64.5% | 92.6% | 100.0% | 18/194 (9.3%) | 473.0s |
| B1 | **T35** | `STD` | `16/78/100/0` | **80.6%** | 80.7% | 93.5% | 73.5% | 96.6% | 98.1% | 20/194 (10.3%) | 548.8s |
| B1 | **T36** | `STD` | `11/94/89/0` | **79.6%** | 80.7% | 97.1% | 74.6% | 95.5% | 100.0% | 34/194 (17.5%) | 877.9s |
| B1 | **T37** | `STD` | `11/66/117/0` | **85.2%** | 85.4% | 93.4% | 75.5% | 91.9% | 94.0% | 4/194 (2.1%) | 478.6s |
| B1 | **T38** | `STD` | `5/83/106/0` | **83.3%** | 83.3% | 90.8% | 76.7% | 92.3% | 95.6% | 11/194 (5.7%) | 479.9s |
| B1 | **T39** | `STD` | `13/67/114/0` | **85.6%** | 85.9% | 86.1% | 81.0% | 91.6% | 92.8% | 5/194 (2.6%) | 517.9s |
| B1 | **T40** | `STD` | `22/69/103/0` | **85.4%** | 85.4% | 97.8% | 77.2% | 97.0% | 98.4% | 12/194 (6.2%) | 561.0s |
| B2 | **T02** | `HIGH` | `22/107/65/0` | **84.5%** | 86.5% | 91.4% | 88.6% | 88.1% | 90.9% | 27/194 (13.9%) | 413.6s |
| B2 | **T05** | `HIGH` | `16/90/88/0` | **84.9%** | 84.9% | 81.9% | 89.6% | 82.9% | 87.3% | 17/194 (8.8%) | 457.5s |
| B2 | **T07** | `HIGH` | `20/97/77/0` | **86.2%** | 87.0% | 91.4% | 87.6% | 88.9% | 93.3% | 15/194 (7.7%) | 410.9s |
| B2 | **T12** | `HIGH` | `24/101/69/0` | **83.7%** | 84.9% | 86.3% | 89.9% | 77.1% | 83.7% | 16/194 (8.2%) | 469.7s |
| B2 | **T18** | `HIGH` | `23/88/83/0` | **84.9%** | 84.9% | 78.2% | 94.5% | 77.6% | 78.1% | 29/194 (14.9%) | 487.4s |
| B2 | **T42** | `HIGH` | `14/95/85/0` | **84.8%** | 84.9% | 82.4% | 89.9% | 82.8% | 81.8% | 25/194 (12.9%) | 550.5s |
| B2 | **T26** | `HIGH` | `15/96/83/0` | **82.2%** | 82.3% | 79.1% | 88.8% | 76.5% | 78.0% | 19/194 (9.8%) | 559.2s |
| B2 | **T41** | `STD` | `15/94/85/0` | **84.4%** | 84.9% | 91.7% | 83.2% | 86.4% | 92.3% | 20/194 (10.3%) | 709.1s |
| B2 | **T48** | `STD` | `11/82/101/0` | **81.7%** | 81.8% | 78.3% | 82.8% | 83.3% | 91.9% | 21/194 (10.8%) | 515.0s |
| B2 | **T50** | `STD` | `13/80/101/0` | **84.0%** | 84.4% | 72.8% | 93.1% | 81.1% | 84.4% | 8/194 (4.1%) | 1076.7s |
| **TB** | **20 Repo** | `7` HIGH / `13` STD | `0` `?` trên 20/20 | **83.5%** | **84.0%** | **87.9%** | **81.7%** | **88.5%** | **91.7%** | **16.3/194 (8.4%)** | **557.5s** |

### Điểm mạnh & điểm cần cải thiện — Module 2
- **Điểm mạnh:**
  - **Ổn định trên cả 20 repo đa lĩnh vực:** Macro-F1 dao động hẹp `77.1% – 90.6%` (TB **`83.5%`**), Accuracy **`84.0%`**, không bị sụt giảm khi chuyển sang nhóm **HIGH-RISK AI** (Batch 2 đạt **84.1%**, cao hơn Batch 1 **+1.2 pp**).
  - **Tối ưu chi phí Opus mạnh:** Chỉ leo thang trung bình **`16.3 / 194` rules (`8.4%`)** sang Opus — cắt giảm **~91.6%** lượng rule phải kiểm toán sâu bằng model đắt nhất.
  - **Độ tin cậy vận hành:** **`0` shard fail (`failedShards = []`)** trên cả 20 repo nhờ cơ chế shard độc lập + retry lỗi mạng tạm thời.
- **Điểm cần cải thiện:**
  - **Nhóm FN lặp lại:** `check-illegal-content-handling`, `check-child-content-control`, `check-child-harm-content`, `check-violating-content-handling`, `check-no-harmful-fake-content` thường bị Haiku/Sonnet loại ở các hệ thống nội bộ/LAN kín/không trẻ em (khác định nghĩa ranh giới với GT vốn vẫn áp cho chủ quản hệ thống).
  - **Nhóm FP lặp lại (Batch 1):** `check-cia`, `check-disclosure`, `check-fault-handling`, `check-accessible-ui`, `check-quality-criteria`, `check-pre-deployment-tests` do model chọn an toàn (`fail-safe APPLICABLE`) cho các nghĩa vụ thường trực dù kỳ ngắn chưa phát sinh sự kiện.
  - **Hướng xử lý chuẩn production (không hardcode):** Làm rõ ranh giới `standing-obligation` vs `event-triggered` và phạm vi áp dụng của nhóm `content-handling` / `child-*` ngay trong trường `applicabilityGuidance` của rule catalog.

---

## Nguồn dữ liệu & báo cáo chi tiết
- Báo cáo Phase 1 Batch 1 (`T31–T40`): `docs/scan-reports/phase1_t31_t40_report.md`
- Báo cáo Phase 2 Batch 1 (`T31–T40`): `docs/scan-reports/phase2_t31_t40_report.md`
- Báo cáo Batch 2 (`10 repo mới`): `docs/scan-reports/batch2_10repos_phase1_phase2_report.md`
- Ground Truth & Business Context (20 repo): `docs/ground-truth/`
- Checkpoints live Phase 2 (20 repo): `docs/eval-checkpoints/<REPO_ID>/phase2_compact_live/`
