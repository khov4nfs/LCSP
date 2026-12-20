# Ground Truth — T40 (`langgenius/dify`)

- **Repository:** https://github.com/langgenius/dify
- **Stack:** Python (FastAPI/Flask) + TypeScript — LLM Workflows / RAG / Agents Platform
- **Bản chất AI:** Nền tảng xây dựng ứng dụng LLM, RAG pipeline, Agent orchestration & Moderation.

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `api/core/model_runtime/**` | Lõi kết nối đa nhà cung cấp LLM (OpenAI, Anthropic, Gemini, Bedrock, Ollama...). |
| `api/core/agent/**` | Bộ điều phối Agent (ReAct, Function Calling). |
| `api/core/rag/**` | Pipeline RAG (indexing, retrieval, rerank, text_splitter). |
| `api/core/workflow/**` | Engine chạy workflow LLM. |
| `api/core/prompt/**` | Quản lý & dựng prompt hệ thống. |
| `api/core/moderation/**`, `api/services/hosted_moderation_adapters.py` | Kiểm duyệt nội dung AI. |
| `api/pyproject.toml` | Khai báo dependency AI/LLM của backend. |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `web/i18n/**` (hàng nghìn file dịch), `web/public/**`, `packages/dify-ui-docs/**`, `api/tests/**`
