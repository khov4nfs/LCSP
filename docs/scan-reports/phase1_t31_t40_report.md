# Báo cáo đánh giá Phase 1 — Repository Scanner (`T31–T40`)

- **Ngày báo cáo:** 2026-12-19
- **Nhánh:** `feat/LCSP-0-repo-scanner-recall-precision`
- **Module:** `deepagents/tools/common/capabilities/platform/repository_scanner.py`
- **Tính chất:** **100% deterministic** (phân tích tĩnh, manifest, và lan truyền import 1-hop — **không dùng LLM**, **0 token**).
- **Nguồn đối chiếu Ground Truth:** `docs/ground-truth/T31_ground_truth.md` .. `T40_ground_truth.md`.

---

## 1. Vai trò của Phase 1 trong toàn bộ kiến trúc LCSP

Phase 1 **không** phải là bước kết luận pháp lý hay đọc hiểu sâu toàn bộ mã nguồn. Nhiệm vụ của Phase 1 là tạo **bản đồ AI ban đầu (`repository_profile.json` + `ai_inventory`)** nhanh, deterministic và có digest kiểm toán để bàn giao cho hai bước sau:

- **Phase 2 (`rule_selector.py` + `batch_evaluator.py`):** Dùng bản tóm tắt gọn (`format_ai_inventory_compact`) + mô tả/câu trả lời Intake của khách hàng để sàng lọc nhanh các rule pháp lý (`INCLUDE` / `EXCLUDE` / `UNKNOWN`).
- **Phase 3 (`assessment-root` + `repository-researcher`):** **Dựa vào các file và manifest hạt giống từ Phase 1 để chủ động tìm kiếm lan ra trực tiếp trong sandbox** (`grep`, `read_file`) — lần theo lời gọi RPC plugin, service nội bộ, cấu hình lưu trữ, luồng dữ liệu, và thu thập bằng chứng chính thức.

---

## 2. Tổng quan tiến triển Trước vs Sau (T31–T40)

| Chỉ số | Bản gốc (`develop`) | Bản chuẩn Production hiện tại | Thay đổi |
|---|---:|---:|---:|
| **Phân loại repo Có/Không AI (`10/10`)** | `100.0%` | **`100.0%`** | Giữ vững `10/10` (`TP=9, TN=1, FP=0, FN=0`) |
| **Macro-Precision** *(10 repo / 9 repo AI)* | `86.5%` / `85.0%` | `78.1%` / `75.7%` | Tăng nhẹ FP do 1-hop caller & `T40` manifest vdb/trace thật |
| **Macro-Recall** *(10 repo / 9 repo AI)* | `75.2%` / `72.5%` | **`84.4%` / `82.6%`** | **`+9.2%` / `+10.1%`** |
| **Macro-F1** *(10 repo / 9 repo AI)* | `75.7%` / `73.0%` | **`80.5%` / `78.4%`** | **`+4.8%` / `+5.4%`** |
| **Riêng `T31–T39` *(loại trừ T40 plugin RPC)*** | — | **Prec `83.8%` · Rec `91.0%` · Macro-F1 `86.6%`** | 5/9 repo đạt `100%` Recall |
| **File nhiễu phi-production lọt Top Tier-1** | `10` | **`0–1`** *(tách sang `nonProductionAiFiles`)* | Giảm ~90% |
| **Unit tests & Docs gate** | `23/23` | **`27/27 passed`** · `check:business-logic-docs`: **`0 missing/invalid`** | Xanh toàn bộ |

---

## 3. Bảng kết quả chi tiết từng repo (`T31–T40`)

| ID | Repository | Commit | Đã quét / Tổng | File AI (`T1/T2`) | Non-Prod | TP (file) | FP (file) | Precision | Recall | F1 | Khớp GT | Thời gian |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **T31** | `tkhudson/AI-Powered-Customer-Support-Chatbot` | `65e8ffcf` | `99/16871` | `4/1` | `0` | `5` | `0` | `100.0%` | `83.3%` | **`90.9%`** | `5/6` | `0.03s` |
| **T32** | `fosys/pub-psychotest` *(GitLab, No-AI)* | `f8bd0245` | `3921/10362` | `0/0` | `0` | `0` | `0` | `100.0%` | `100.0%` | **`100.0%`** | `0/0` | `6.72s` |
| **T33** | `bhavyagirugu08/Insurance-Fraud-Detection-system-` | `e6a9e8f2` | `12/14` | `2/0` | `0` | `2` | `0` | `100.0%` | `100.0%` | **`100.0%`** | `2/2` | `0.00s` |
| **T34** | `hacksider/Deep-Live-Cam` | `a9242751` | `55/76` | `21/1` | `1` | `13` | `9` | `59.1%` | `77.8%` | **`67.2%`** | `7/9` | `0.09s` |
| **T35** | `facefusion/facefusion` | `decc6c9d` | `244/247` | `24/1` | `0` | `16` | `9` | `64.0%` | `70.0%` | **`66.9%`** | `7/10` | `0.23s` |
| **T36** | `myshell-ai/OpenVoice` | `74a1d147` | `26/37` | `12/2` | `0` | `11` | `3` | `78.6%` | `100.0%` | **`88.0%`** | `11/11` | `0.05s` |
| **T37** | `ageitgey/face_recognition` | `9f3061aa` | `72/106` | `3/2` | `0` | `5` | `0` | `100.0%` | `100.0%` | **`100.0%`** | `5/5` | `0.01s` |
| **T38** | `serengil/deepface` | `a8f96279` | `317/405` | `103/1` | `3` | `90` | `14` | `86.5%` | `87.5%` | **`87.0%`** | `7/8` | `0.68s` |
| **T39** | `deepinsight/insightface` | `c6c3af7b` | `2124/2219` | `351/3` | `26` | `233` | `121` | `65.8%` | `100.0%` | **`79.4%`** | `7/7` | `2.53s` |
| **T40** | `langgenius/dify` | `3552815c` | `11749/13923` | `13/9` | `0` | `6` | `16` | `27.3%` | `25.0%` | **`26.1%`** | `2/8` | `13.12s` |

*Không repo nào chạm trần `hitFileLimit` (`0/10`).*

---

## 4. Các cải thiện chuẩn Production đã triển khai

1. **Sửa lỗi parser `pyproject.toml` & hỗ trợ PEP 735 `[dependency-groups]`:** Xử lý chính xác dấu `]` bên trong chuỗi extras (ví dụ `"pydantic[email]"`) để không cắt sớm mảng `dependencies`.
2. **Mở rộng catalog thư viện AI chuẩn công nghiệp (0 hardcode theo repo):**
   - Vector DB: `qdrant-client`, `weaviate-client`, `pymilvus`, `pgvector`, `chromadb`, `faiss-cpu/gpu`, `pinecone`.
   - Cloud AI & Observability: `google-cloud-aiplatform`, `azure-ai-inference`, `langfuse`, `langsmith`, `tiktoken`, `litellm`, `langgraph`, `crewai`, `pydantic-ai`, `mcp`, `cohere`, `mistralai`, `groq`, `ollama`, `vllm`.
   - Tín hiệu kiến trúc ML/LLM chuẩn: ONNX Execution Providers (`CUDA/CoreML/TensorRT/Dml/OpenVINO/ROCm`), `InferenceSession(`, HuggingFace Hub & URL trọng số (`.onnx/.safetensors/.gguf/.pth/.tflite`), `ChatPromptTemplate`/`PromptTemplate`, `AgentExecutor`/`ReActAgent`/`ToolCallingAgent`, `VectorStoreRetriever`/`BaseRetriever`.
3. **Lan truyền 1-hop local AI caller an toàn:** Tự động phát hiện các module production import trực tiếp engine AI nội bộ (ví dụ `GameSession.js`, `face_detector.py`, `processors/modules/*`). Có bộ lọc `_GENERIC_MODULE_STEMS` + `_SHARED_DATA_STEM_SUFFIXES` (`choices`, `options`, `dto`, `*_types`, `*_entities`, `*_schemas`, ...) để tránh kéo các lớp UI/HTTP thuần.
4. **Tách thư mục phi-production & xếp hạng đa dạng module:** Tách `tests`, `spec`, `experiments`, `benchmarks`, `examples`, `evaluation`, `evals`, `docs`, `docker` sang `nonProductionAiFiles` (giữ nguyên cho kiểm toán nhưng không làm bẩn Tier-1).
5. **Định dạng nén `format_ai_inventory_compact(inventory, max_chars=1500)`:** Chứa được **17–24 file** trong cùng budget `1,500` ký tự (tăng **2.6× – 4.8×** so với `json.dumps(...)[:1500]` vốn chỉ chứa được 4–7 file).

---

## 5. Giới hạn đã ghi nhận (minh bạch)

- **T40 (`langgenius/dify` — `Rec 25.0%`, `Prec 27.3%`, `F1 26.1%`):**
  - Ở Dify `1.17.1`, toàn bộ lời gọi SDK nhà cung cấp LLM (`openai`, `anthropic`, `bedrock`...) đã tách sang daemon plugin riêng (`dify-plugin-daemon`) qua RPC nội bộ nên các thư mục `api/core/{model_runtime,agent,workflow,prompt,moderation}` không còn import SDK AI công khai.
  - Phần lớn `16` file bị đếm là FP thực ra là **manifest AI thật** (`api/providers/vdb/{chroma,milvus,pgvector,qdrant,weaviate}`, `api/providers/trace/{langfuse,langsmith}`) chưa được liệt kê trong `docs/ground-truth/T40_ground_truth.md`.
  - Phase 1 đã trả về đủ **22 file AI hạt giống** (`api/pyproject.toml` Vertex AI, `api/core/rag/*`, `api/providers/vdb/*`, `api/providers/trace/*`) để **Phase 3 DeepAgent** tự động lần rộng sang `api/core/*` trong sandbox.
- **T35 (`facefusion` — `7/10`):** 3 file `facefusion.py`, `facefusion/core.py`, `facefusion/face_analyser.py` nằm ở hop thứ 2 (được Phase 3 lần theo import trực tiếp từ hop 1).
