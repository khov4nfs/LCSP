# Báo cáo tổng hợp Phase 2 (Rule Selection / Applicability Gate) — T31 đến T40

- **Mục tiêu:** Đánh giá live Phase 2 (`Haiku Group Gate` → `P1 Sonnet Cross-Verifier` → `P2 Parallel Sonnet`, `max_workers=2`) trên toàn bộ **10 repo (`T31–T40`)**, dùng `194` AssessmentRules thật từ `lcsp_local` (`192` unique slugs khi đối chiếu GT theo slug) và `aiInventory` thật từ Phase 1 (`format_ai_inventory_compact`, `max_chars=1500`).
- **Trạng thái Ground Truth:** **10/10 repo đạt `0` rule `?` (UNKNOWN)** — toàn bộ rule `?` đã được đóng bằng bổ sung bối cảnh nghiệp vụ rõ ràng trong từng file `docs/ground-truth/T3x_legal_rules_ground_truth.md`.
- **Độ ổn định runtime:** **`0` shard fail trên cả 10/10 repo (`failedShards = []`)**.

## 1. Bảng kết quả Phase 2 theo từng repo (`T31–T40`)

| Repo | GT (`1-0`/`1-1`/`0`/`?`) | Macro-F1 | Accuracy | Recall (APP) | Precision (APP) | F1 (APP) | F1 (NA) | Haiku NA Prec | P1 NA Prec | Opus Esc | Thời gian |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **T31** | `65/16/113/0` | **81.7%** | 81.8% | 93.8% | 71.4% | 81.1% | 82.4% | 98.0% (48/49) | 100.0% (29/29) | 16/194 (8.2%) | 565.5s |
| **T32** | `10/45/139/0` | **90.6%** | 92.2% | 90.7% | 83.1% | 86.7% | 94.5% | 96.9% (94/97) | 97.7% (86/88) | 3/194 (1.5%) | 491.0s |
| **T33** | `7/63/124/0` | **79.6%** | 80.2% | 88.4% | 67.0% | 76.2% | 83.0% | 92.5% (74/80) | 94.4% (68/72) | 5/194 (2.6%) | 506.1s |
| **T34** | `6/71/117/0` | **77.1%** | 77.1% | 93.4% | 64.5% | 76.3% | 77.8% | 92.6% (63/68) | 100.0% (46/46) | 18/194 (9.3%) | 473.0s |
| **T35** | `16/78/100/0` | **80.6%** | 80.7% | 93.5% | 73.5% | 82.3% | 78.9% | 96.6% (57/59) | 98.1% (51/52) | 20/194 (10.3%) | 548.8s |
| **T36** | `11/94/89/0` | **79.6%** | 80.7% | 97.1% | 74.6% | 84.4% | 74.8% | 95.5% (42/44) | 100.0% (40/40) | 34/194 (17.5%) | 877.9s |
| **T37** | `11/66/117/0` | **85.2%** | 85.4% | 93.4% | 75.5% | 83.5% | 86.9% | 91.9% (68/74) | 94.0% (63/67) | 4/194 (2.1%) | 478.6s |
| **T38** | `5/83/106/0` | **83.3%** | 83.3% | 90.8% | 76.7% | 83.2% | 83.5% | 92.3% (72/78) | 95.6% (65/68) | 11/194 (5.7%) | 479.9s |
| **T39** | `13/67/114/0` | **85.6%** | 85.9% | 86.1% | 81.0% | 83.4% | 87.8% | 91.6% (87/95) | 92.8% (77/83) | 5/194 (2.6%) | 517.9s |
| **T40** | `22/69/103/0` | **85.4%** | 85.4% | 97.8% | 77.2% | 86.3% | 84.4% | 97.0% (64/66) | 98.4% (61/62) | 12/194 (6.2%) | 561.0s |
| **Trung bình (Macro 10 repo)** | `0` `?` trên 10/10 | **82.9%** | **83.3%** | **92.5%** | **74.5%** | **82.3%** | **83.4%** | **94.5%** | **97.1%** | **12.8/194 (6.6%)** | **550.0s** |

## 2. Phân tích lỗi lặp lại (FN & FP phổ biến nhất trên 10 repo)

### Top 10 False Negatives (AI loại `NOT_APPLICABLE`, GT là `APPLICABLE`)
| Rule slug | Số repo bị FN / 10 | Ghi chú |
| :--- | :---: | :--- |
| `check-illegal-content-handling` | **8/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-child-content-control` | **8/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-child-harm-content` | **7/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-violating-content-handling` | **6/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-no-harmful-fake-content` | **5/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-integrated-security` | **2/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-no-deceptive-impersonation` | **2/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-marker-content` | **2/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-consent-no-bundling` | **1/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |
| `check-consent-verifiability` | **1/10** | Lệch ranh giới phạm vi (ví dụ: nội bộ/LAN kín/không trẻ em so với quy tắc chung trên GT) |

### Top 10 False Positives (AI giữ `APPLICABLE`, GT là `NOT_APPLICABLE`)
| Rule slug | Số repo bị FP / 10 | Ghi chú |
| :--- | :---: | :--- |
| `check-cia` | **10/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-disclosure` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-fault-handling` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-accessible-ui` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-quality-criteria` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-pre-deployment-tests` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-risk-limiting-measures` | **9/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-bias-measures` | **8/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-data-governance` | **7/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |
| `check-user-data-controls` | **7/10** | AI giữ fail-safe nghĩa vụ thường trực dù kỳ giả lập chưa có sự kiện phát sinh |

## 3. Nhận định & kết luận

- **An toàn chống bỏ sót (Recall & P1 NA Precision):** Recall (APP) trung bình đạt **`92.5%`**, P1 Cross-Verifier NA Precision đạt **`97.1%`** (trong đó T31, T34, T36 đạt **100.0%**). Tổng FN rất thấp và tập trung ở một nhóm nhỏ rule có ranh giới phạm vi nội dung/trẻ em.
- **Cân bằng Precision & chi phí Opus:** Macro-F1 trung bình **`82.9%`** (cao nhất **T32: 90.6%**, thấp nhất **T34: 77.1%**). Tỷ lệ leo thang Opus trung bình chỉ **`12.8/194 (6.6%)`**, tức giảm ~93% số rule phải chạy sâu sang Opus.
- **Phân tích FP/FN có tính hệ thống:** Hầu hết FN lặp lại (`check-child-content-control`, `check-child-harm-content`, `check-illegal-content-handling`, `check-violating-content-handling`, `check-no-harmful-fake-content`) đều xuất phát từ **một khác biệt định nghĩa duy nhất** giữa model (chỉ áp khi hệ thống hướng công chúng/có trẻ em) và GT R02 (vẫn áp nghĩa vụ kiểm soát nội dung cho chủ quản hệ thống). Tương tự, các FP chủ yếu do model ưu tiên an toàn (`fail-safe APPLICABLE`) cho các nghĩa vụ thường trực dù chưa xảy ra sự cố trong kỳ ngắn.
- **Cải thiện tiếp theo nếu muốn nâng Macro-F1 vượt 90%:** Làm rõ định nghĩa phạm vi áp dụng của nhóm `content-handling` / `child-*` và `standing-obligation` vs `event-triggered` trong `applicabilityGuidance` của catalog (không hardcode theo repo).

## 4. Artefacts
- Ground Truth (`0` `?`): `docs/ground-truth/T31_legal_rules_ground_truth.md` .. `T40_legal_rules_ground_truth.md`
- Checkpoints live: `docs/eval-checkpoints/T31/phase2_compact_live/` .. `T40/phase2_compact_live/`
