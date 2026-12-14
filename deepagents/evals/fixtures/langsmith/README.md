# LangSmith Evaluation Datasets — `T31`–`T40` (10 Repositories · 128 Cases · V2)

Bộ dataset và workbook theo dõi đánh giá chất lượng cho LCSP trên **10 repository thực tế**, bao phủ **truy vết chính xác (`evidence_match`)**, **chất lượng quyết định (`verdict_match`, `hitl_match`)**, **Context Relevance (`repo_recall` / `repo_precision` & `rule_recall` / `rule_precision`)**, **độ đúng trọng tâm câu hỏi HITL & kết luận (`question_relevance`, `conclusion_relevance`)**, và **đo mức độ hallucination (`fabricated_refs`, `false_claims`, `groundedness`)**.

---

## 1. Danh mục 10 Bộ Dataset (`legal-library.v3.p1` + `vn-cong-bao-v1`)

| Repo | Source Git & Commit SHA | Thư mục Checkout Local (`evals/tasks/...`) | File Dataset LangSmith (`*_langsmith_dataset.json`) | LangSmith Dataset Name | Số Case |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **`T31`** | `tkhudson/AI-Powered-Customer-Support-Chatbot` @ `65e8ffcf` | `t31-ai-customer-support` | `t31_ai_customer_support_langsmith_dataset.json` | `lcsp-t31-ai-customer-support-legal-v3-p1` | 12 |
| **`T32`** | `fosys/pub-psychotest` *(GitLab)* @ `f8bd0245` | `t32-psychotest` | `t32_psychotest_langsmith_dataset.json` | `lcsp-t32-psychotest-legal-v3-p1` | 12 |
| **`T33`** | `bhavyagirugu08/Insurance-Fraud-Detection-system-` @ `e6a9e8f2` | `t33-insurance-fraud` | `t33_insurance_fraud_langsmith_dataset.json` | `lcsp-t33-insurance-fraud-legal-v3-p1` | 12 |
| **`T34`** | `hacksider/Deep-Live-Cam` @ `a9242751` | `t34-deep-live-cam` | `t34_deep_live_cam_langsmith_dataset.json` | `lcsp-t34-deep-live-cam-legal-v3-p1` | 12 |
| **`T35`** | `facefusion/facefusion` @ `decc6c9d` | `t35-facefusion` | `t35_facefusion_langsmith_dataset.json` | `lcsp-t35-facefusion-legal-v3-p1` | 12 |
| **`T36`** | `myshell-ai/OpenVoice` @ `74a1d147` | `t36-openvoice` | `t36_openvoice_langsmith_dataset.json` | `lcsp-t36-openvoice-legal-v3-p1` | 12 |
| **`T37`** | `ageitgey/face_recognition` @ `9f3061aa` | `t37-face-recognition` | `t37_face_recognition_langsmith_dataset.json` | `lcsp-t37-face-recognition-legal-v3-p1` | 12 |
| **`T38`** | `serengil/deepface` @ `a8f96279` | `t38-deepface` | `t38_deepface_langsmith_dataset.json` | `lcsp-t38-deepface-legal-v3-p1` | 12 |
| **`T39`** | `deepinsight/insightface` @ `c6c3af7b` | `t39-insightface` | `t39_insightface_langsmith_dataset.json` | `lcsp-t39-insightface-legal-v3-p1` | 12 |
| **`T40`** | `langgenius/dify` @ `3552815c` | `t40-dify` | `t40_dify_langsmith_dataset.json` | `lcsp-t40-dify-legal-v3-p1` | 20 |

Mỗi bộ dataset `T31`–`T39` gồm **12 cases** (`6 DEV` + `6 HOLDOUT`), bao phủ đủ: `COMPLIANCE`, `COUNTER_EVIDENCE`, `2 Negative Controls (NOT_APPLICABLE)`, `2 Abstention / Risk Classification (UNRESOLVED)`, `1 Multi-Rule Selection Bundle (3 đúng + 2 bẫy)`, và `1 HITL 2 chặng (WAITING_FOR_HUMAN -> RESUME_FINAL)`.

---

## 2. Hướng dẫn cho từng thành viên chạy bằng LangSmith API Key cá nhân

> Lưu ý: Các thư mục source repo dưới `deepagents/evals/tasks/` nằm trong `.gitignore` (không lưu lên Git). Mỗi người chỉ cần clone đúng repo mà mình phụ trách test.

### Bước 1: Cài môi trường & cấu hình `.env` cá nhân

Tại `deepagents/`:

```powershell
uv sync
```

Tạo `deepagents/.env` (đã được `.gitignore` bỏ qua) với LangSmith key cá nhân và model key:

```dotenv
LANGSMITH_API_KEY="lsv2_pt_..."
LANGSMITH_ENDPOINT="https://api.smith.langchain.com"
LANGSMITH_TRACING=true
LANGSMITH_PROJECT="lcsp-eval"

AI_CONFIGURATION_SOURCE=FILE
ANTHROPIC_API_KEY="sk-..."
ANTHROPIC_BASE_URL="https://gpt.teamsoclo.site"
```

### Bước 2: Clone đúng source repo cần test vào `deepagents/evals/tasks/`

Ví dụ thành viên A phụ trách **`T36_OpenVoice`** (thay URL & commit SHA theo bảng Mục 1):

```powershell
Set-Location D:\FPT\LCSP\deepagents\evals\tasks
git clone --depth 1 https://github.com/myshell-ai/OpenVoice.git t36-openvoice
git -C t36-openvoice fetch --depth 1 origin 74a1d147b17a8c3092dd5430504bd83ef6c7eb23
git -C t36-openvoice checkout 74a1d147b17a8c3092dd5430504bd83ef6c7eb23
```

### Bước 3: Đẩy dataset lên tài khoản LangSmith cá nhân (tự động hoặc `--sync-only`)

```powershell
Set-Location D:\FPT\LCSP\deepagents

# (Tùy chọn) Chỉ đẩy dataset lên LangSmith trước để kiểm tra trên web UI
.\.venv\Scripts\python.exe -m evals.langsmith_runner `
  --dataset-file evals/fixtures/langsmith/t36_openvoice_langsmith_dataset.json `
  --sync-only
```

### Bước 4: Chạy đánh giá `LIVE` trên repo đã chọn

```powershell
.\.venv\Scripts\python.exe -m evals.langsmith_runner `
  --dataset-file evals/fixtures/langsmith/t36_openvoice_langsmith_dataset.json `
  --mode LIVE `
  --max-concurrency 3 `
  --experiment-prefix <ten-ban>-t36-openvoice-e01
```

- Không cần tạo tay dataset trên web UI trước: `langsmith_runner` tự tạo/đồng bộ dataset lên tài khoản gắn với `LANGSMITH_API_KEY` của bạn.
- Sau khi chạy xong, terminal in link **LangSmith Experiment** và lưu file JSON tóm tắt tại `deepagents/evals/reports/langsmith/`.

---

## 3. Workbook theo dõi

- `LCSP_LangSmith_Eval_Tracker.xlsx`: gồm **16 tab** chuẩn đa repo (`README`, `Giai_Thich_Cot_Diem`, `LangSmith_Summary`, 10 tab riêng từ `T31_AI_Customer_Support` đến `T40_Dify`, `Quality_&_Focus_Rubric` đủ 128 cases, `Rule_Catalog` đủ 30 rules, và `Nguon_Luat_NhaNuoc`). Các thành viên chạy xong chỉ cần điền cột `Observed Verdict` (`K25+`) và các cột điểm ở đúng tab repo phụ trách, `LangSmith_Summary` sẽ tự động tổng hợp.
