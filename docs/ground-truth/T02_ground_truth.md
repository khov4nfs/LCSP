# Manual Ground Truth (Phase 1) — `exam-proctoring-with-tensorflow` (`T02`)

- **Repository:** `https://github.com/rstar327/exam-proctoring-with-tensorflow`
- **Commit SHA:** `bd120d49f163bc62b3675e9b76b2db0845d7322d`
- **Tổng số file được quét:** `154`

## 1. File mã nguồn AI cốt lõi (Ground Truth — 3 files)

| File | Vai trò AI | Phase 1 Scanner |
| :--- | :--- | :---: |
| `backend/score/score.js` | Gọi trực tiếp `openai` (`chat.completions.create`) để chấm bài tự luận. | **TP** |
| `backend/controllers/quesController.js` | Import và gọi trực tiếp `backend/score/score.js`. | **TP** |
| `frontend/src/views/student/Components/WebCam.jsx` | Import `@tensorflow-models/coco-ssd` + webcam + `AudioContext` giám sát thí sinh gian lận theo thời gian thực. | **FN** *(scanner chưa bắt `@tensorflow-models/*` trong JS/JSX)* |

*(Manifest/config phát hiện đúng: `package.json [OpenAI SDK]`, `frontend/package.json [TensorFlow.js]`, `.env.example [OPENAI_API_KEY]`.)*

## 2. Kết quả đo lường Phase 1 (`T02`)
- **Repo-level AI detection:** **TP (PASS)**
- **File-level (core AI code):** `TP=2, FP=0, FN=1` → **Precision `100.0%`**, **Recall `66.7%`**, **F1 `80.0%`**
- **Điểm cải thiện phát hiện được:** Bổ sung pattern `@tensorflow-models/` cho JS/TS/JSX trong `repository_scanner.py`.
