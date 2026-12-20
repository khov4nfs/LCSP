# Manual Ground Truth (Phase 1) — `FlowiseAI/Flowise` (`T41`)

- **Repository:** `https://github.com/FlowiseAI/Flowise`
- **Commit SHA:** `9291856d1ea4a4ceea9f8fef8ce14f4f6c81e8eb`
- **Tổng số file được quét:** `2,055`
- **Bản chất:** Nền tảng kéo thả agentic/RAG đa node bằng **TypeScript/JavaScript** (`OpenAI`, `AWS Bedrock`, `Google Vertex AI`, `Ollama`, `MCP`, `LangChain`).

## 1. Kết quả đo lường Phase 1 (`T41`)
- **Ground Truth (TS/JS import tĩnh trong `packages/`):** `317` file lõi AI SDK (`openai`, `@anthropic-ai/`, `@langchain/`, `langchain`, `@google/generative-ai`, `@google-cloud/vertexai`, `@aws-sdk/client-bedrock`, `@modelcontextprotocol/`, `ollama`, ...).
- **Scanner phát hiện (`tier1CoreAiFiles`):** `440` file (`nonProductionAiFiles`: `2`).
- **Repo-level AI detection:** **TP (PASS)**
- **File-level:** `TP=252, FP=188, FN=65` → **Precision `57.3%`**, **Recall `79.5%`**, **F1 `66.6%`**
- **Nhận xét kỹ thuật:** FP tập trung ở `packages/components/credentials/*.credential.ts` (khai báo credential cho tích hợp bên thứ ba); FN ở các file cache/tracer `@langchain`.
