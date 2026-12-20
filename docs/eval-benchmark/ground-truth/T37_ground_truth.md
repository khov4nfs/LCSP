# Ground Truth — T37 (`ageitgey/face_recognition`)

- **Repository:** https://github.com/ageitgey/face_recognition
- **Stack:** Python / dlib / Biometric Face Recognition
- **Bản chất AI:** Thư viện & CLI nhận diện, mã hóa 128-d face encoding và so khớp khuôn mặt.

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `face_recognition/api.py` | Lõi AI: `face_locations`, `face_landmarks`, `face_encodings`, `compare_faces` (dùng `dlib`). |
| `face_recognition/face_recognition_cli.py` | CLI quét thư mục ảnh `scan_known_people` và so khớp khuôn mặt. |
| `face_recognition/face_detection_cli.py` | CLI phát hiện khuôn mặt. |
| `setup.py`, `requirements.txt` | Khai báo `dlib`, `face_recognition_models`. |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `examples/**` (24+ file ví dụ), `tests/**`, `docs/**`, `docker/**`
