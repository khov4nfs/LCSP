# Manual Ground Truth (Phase 1) — `Project-MONAI/MONAI` (`T42`)

- **Repository:** `https://github.com/Project-MONAI/MONAI`
- **Commit SHA:** `b4dce70e165dc33e060ce2cda02e16c9c87b2249`
- **Tổng số file được quét:** `1,549`
- **Bản chất:** Framework AI y tế chuẩn production (PyTorch, ONNX, HuggingFace Model Hub, Remote Model Weight URL, scikit-learn, Federated Learning).

## 1. Kết quả đo lường Phase 1 (`T42`)
- **Ground Truth (import tĩnh trong `monai/`):** `298` file lõi AI (`torch`, `onnx`, `onnxruntime`, `sklearn`, `transformers`, `huggingface_hub`, `monai.networks`, `monai.fl`).
- **Scanner phát hiện (`tier1CoreAiFiles`):** `358` file (`nonProductionAiFiles`: `2` file test/non-prod đã tách riêng).
- **Repo-level AI detection:** **TP (PASS)**
- **File-level:** `TP=293, FP=65, FN=5` → **Precision `81.8%`**, **Recall `98.3%`**, **F1 `89.3%`**
- **Sample FN (5):** `monai/data/test_time_augmentation.py`, `monai/fl/client/client_algo.py`, `monai/fl/utils/exchange_object.py`, `monai/fl/utils/filters.py`, `monai/handlers/trt_handler.py`.
- **Sample FP (65, chủ yếu 1-hop caller `__init__.py` / `auto3dseg/`):** `monai/_extensions/__init__.py`, `monai/apps/auto3dseg/__init__.py`, `monai/apps/auto3dseg/hpo_gen.py`, `monai/apps/datasets.py`.
