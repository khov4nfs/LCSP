# Manual Ground Truth (Phase 1) — `ultralytics/ultralytics` (`T50`)

- **Repository:** `https://github.com/ultralytics/ultralytics`
- **Commit SHA:** `4d221e9bda7dfa035bb5eed4e35106ee5d0fb269`
- **Tổng số file được quét:** `1,062`
- **Bản chất:** Framework thị giác máy tính YOLO đa nhiệm (`PyTorch`, `ONNX Runtime`, `TensorFlow/Keras`, `OpenAI SDK`, tracking/ReID, OCR, FastSAM, RT-DETR).

## 1. Kết quả đo lường Phase 1 (`T50`)
- **Ground Truth (import tĩnh trong `ultralytics/`):** `141` file lõi AI (`torch`, `onnx`, `onnxruntime`, `tensorflow`, `keras`, `openai`, `coremltools`, `openvino`, `tensorrt`).
- **Scanner phát hiện (`tier1CoreAiFiles`):** `201` file (`nonProductionAiFiles`: `2`).
- **Repo-level AI detection:** **TP (PASS)**
- **File-level:** `TP=141, FP=60, FN=0` → **Precision `70.1%`**, **Recall `100.0%`**, **F1 `82.5%`**
- **Nhận xét:** Bắt **100% file AI cốt lõi (`0` FN)**; FP chủ yếu từ `.github/scripts/*` và `__init__.py` / `data/` re-exports.
