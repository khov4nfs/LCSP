# Manual Ground Truth (Phase 1) — `rom1504/img2dataset` (`T48`)

- **Repository:** `https://github.com/rom1504/img2dataset`
- **Commit SHA:** `95523bc7579745a1749b8132d408b9fea89a338e`
- **Tổng số file được quét:** `71`

## 1. File mã nguồn AI cốt lõi (Ground Truth — 2 files)

| File | Vai trò AI | Phase 1 Scanner |
| :--- | :--- | :---: |
| `img2dataset/writer.py` | Ghi dataset định dạng huấn luyện TFRecord (`tensorflow`). | **TP** |
| `img2dataset/main.py` | Orchestrator chính gọi `writer.py` tạo pipeline dữ liệu huấn luyện AI. | **TP** |

## 2. Kết quả đo lường Phase 1 (`T48`)
- **Repo-level AI detection:** **TP (PASS)**
- **File-level (core AI code):** `TP=2, FP=0, FN=0` → **Precision `100.0%`**, **Recall `100.0%`**, **F1 `100.0%`**
