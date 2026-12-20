# Manual Ground Truth (Phase 1) — `AI-Powered-Resume-Filtering-and-Ranking` (`T12`, thay thế `T13` template rỗng)

- **Repository:** `https://github.com/AI-Resume-Filtering/AI-Powered-Resume-Filtering-and-Ranking`
- **Commit SHA:** `9904707ccd43fcb3284a2d6335bb353bb0d74ca4`
- **Tổng số file được quét:** `126`
- **Ghi chú:** `T13` (`TalhaNadeem001/AI_Applicant_Tracking_System`) chỉ là React Router starter template không có AI nên được thay thế bằng `T12` cùng nhóm `Employment / hiring`.

## 1. File mã nguồn AI cốt lõi (Ground Truth — 5 files)

| File | Vai trò AI | Phase 1 Scanner |
| :--- | :--- | :---: |
| `Backend/Ai_Scoring/Ai_Scoring/semantic_matcher.py` | Gọi thẳng REST `https://api.openai.com/v1/embeddings` (`text-embedding-3-small`) hoặc local `sentence-transformers`. | **TP** |
| `Backend/Ai_Scoring/Ai_Scoring/model_trainer.py` | Huấn luyện `RandomForestClassifier` (`scikit-learn`) chấm điểm CV. | **TP** |
| `Backend/app/routes/application_routes.py` | API route gọi `model_trainer.py`. | **TP** |
| `Backend/app/services/jd_deduplicator.py` | Service gọi `semantic_matcher.py`. | **TP** |
| `Backend/app/services/pipeline_service.py` | Pipeline service gọi `semantic_matcher.py`. | **TP** |

*(Manifest/config phát hiện đúng: `requirements.txt`, `Backend/requirements.txt`, `Backend/.env.example`.)*

## 2. Kết quả đo lường Phase 1 (`T12`)
- **Repo-level AI detection:** **TP (PASS)**
- **File-level (core AI code):** `TP=5, FP=0, FN=0` → **Precision `100.0%`**, **Recall `100.0%`**, **F1 `100.0%`**
