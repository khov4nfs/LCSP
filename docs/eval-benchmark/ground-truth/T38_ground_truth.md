# Ground Truth — T38 (`serengil/deepface`)

- **Repository:** https://github.com/serengil/deepface
- **Stack:** Python / TensorFlow / Keras / Biometric & Emotion Analysis
- **Bản chất AI:** Nhận diện khuôn mặt + suy luận thuộc tính nhạy cảm (tuổi, giới tính, cảm xúc, chủng tộc).

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `deepface/DeepFace.py` | API chính: `verify`, `find`, `represent`, `analyze` (age/gender/emotion/race), `stream`. |
| `deepface/modules/**` | Lõi verification, recognition, demography, detection, representation. |
| `deepface/models/**` | Các model khuôn mặt, phát hiện, phân tích nhân khẩu học & chống giả mạo (spoofing). |
| `deepface/api/src/app.py`, `grpc_server.py`, `mcp_server.py` | REST/gRPC/MCP server cung cấp dịch vụ sinh trắc học. |
| `requirements.txt`, `setup.py` | Khai báo `tensorflow`, `keras`, `mtcnn`, `retina-face`... |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `tests/**`, `benchmarks/**`, `experiments/**`, `icon/**`
