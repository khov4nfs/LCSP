# Ground Truth — T39 (`deepinsight/insightface`)

- **Repository:** https://github.com/deepinsight/insightface
- **Stack:** Python / PyTorch / ONNX / MXNet — Biometric & Face Swap SDK
- **Bản chất AI:** Bộ công cụ phát hiện, căn chỉnh, nhận diện khuôn mặt 1:N, phân tích thuộc tính & face swap.

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `python-package/insightface/app/face_analysis.py` | Lõi `FaceAnalysis` phát hiện & trích xuất embedding. |
| `python-package/insightface/model_zoo/**` | Model zoo (ArcFace, RetinaFace, InSwapper face swap, attribute). |
| `recognition/**`, `detection/**`, `alignment/**`, `attribute/**` | Các module huấn luyện & suy luận sinh trắc học. |
| `python-package/setup.py` | Khai báo `onnxruntime`, `numpy`, `scipy`, `scikit-learn`... |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `examples/**`, `benchmarks/**`, `challenges/**`, `cpp-package/**`
