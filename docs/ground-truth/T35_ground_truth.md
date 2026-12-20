# Ground Truth — T35 (`facefusion/facefusion`)

- **Repository:** https://github.com/facefusion/facefusion
- **Stack:** Python / ONNX Runtime / Face manipulation
- **Bản chất AI:** Nền tảng face swap, face enhancer, lip sync, content analyser (NSFW).

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `facefusion.py`, `facefusion/core.py` | Entrypoint & vòng điều phối inference. |
| `facefusion/content_analyser.py` | Model kiểm duyệt nội dung NSFW. |
| `facefusion/face_analyser.py`, `facefusion/face_detector.py`, `facefusion/face_recognizer.py` | Nhận diện & trích xuất sinh trắc học khuôn mặt. |
| `facefusion/processors/modules/**` | Các module AI xử lý khuôn mặt (swapper, enhancer, expression, lip sync). |
| `facefusion/inference_manager.py`, `facefusion/execution.py` | Quản lý ONNX Runtime session. |
| `requirements.txt` | Khai báo dependency AI (`onnxruntime`, `numpy`, `opencv`...). |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `tests/**`, `facefusion/uis/**` (giao diện thuần), `.github/**`
