# Manual Ground Truth (Phase 1) — `commaai/openpilot` (`T26`)

- **Repository:** `https://github.com/commaai/openpilot`
- **Commit SHA:** `1b90e806774cb4e1e00b6621da6e5e890a5c3748`
- **Tổng số file được quét:** `967`

## 1. File mã nguồn AI cốt lõi (Ground Truth — 5 files)

| File | Vai trò AI | Phase 1 Scanner |
| :--- | :--- | :---: |
| `openpilot/selfdrive/modeld/modeld.py` | Runtime nạp và chạy mô hình lái xe (`driving_supercombo.onnx`). | **TP** |
| `openpilot/selfdrive/modeld/dmonitoringmodeld.py` | Runtime giám sát tài xế trong khoang lái (`dmonitoring_model.onnx`). | **TP** |
| `openpilot/selfdrive/controls/controlsd.py` | Bộ điều khiển xe gọi đầu ra từ `modeld.py`. | **TP** |
| `lfs.py` | Script tải trọng số mô hình từ HuggingFace Model Hub. | **TP** |
| `tools/scripts/car/toyota_eps_factor.py` | Script phân tích/hiệu chỉnh dùng `scikit-learn`. | **TP** |

*(Model weights phát hiện đúng: `driving_supercombo.onnx`, `dmonitoring_model.onnx`.)*

## 2. Kết quả đo lường Phase 1 (`T26`)
- **Repo-level AI detection:** **TP (PASS)**
- **File-level (core AI code):** `TP=5, FP=0, FN=0` → **Precision `100.0%`**, **Recall `100.0%`**, **F1 `100.0%`**
