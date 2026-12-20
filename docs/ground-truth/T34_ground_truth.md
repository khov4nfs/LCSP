# Ground Truth — T34 (`hacksider/Deep-Live-Cam`)

- **Repository:** https://github.com/hacksider/Deep-Live-Cam
- **Stack:** Python / InsightFace / ONNX / OpenNSFW2
- **Bản chất AI:** Face swap ảnh/video real-time & file-based dùng InsightFace + ONNX Runtime.

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `run.py` | Entrypoint chính khởi chạy pipeline face swap. |
| `modules/core.py` | Điều phối luồng xử lý frame & model. |
| `modules/face_analyser.py` | Phân tích & trích xuất face embedding (InsightFace). |
| `modules/onnx_optimize.py`, `modules/gpu_processing.py` | Tối ưu & chạy suy luận ONNX Runtime. |
| `modules/processors/frame/**` | Các bộ xử lý face swapper / face enhancer. |
| `modules/model_downloader.py` | Tải checkpoint/weights model AI. |
| `requirements.txt`, `pyproject.toml` | Khai báo dependency AI (`insightface`, `onnxruntime`, `opennsfw2`). |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `locales/**`, `media/**`, `tests/**`, `benchmark_pipeline.py`
