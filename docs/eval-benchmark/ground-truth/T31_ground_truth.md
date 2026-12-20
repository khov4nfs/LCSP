# Báo cáo Quét Thủ Công (Manual Ground Truth) — `AI-Powered-Customer-Support-Chatbot`

- **Repository:** `https://github.com/tkhudson/AI-Powered-Customer-Support-Chatbot`
- **Commit SHA:** `65e8ffcfefb3b097dbe876ecbcfa9b8af4e8e94b`
- **Tổng số file trong repo:** 16.871 file (trong đó ~16.780 file thuộc thư mục `venv/` bị commit nhầm).
- **Cấu trúc thực tế (sau khi loại `venv/`):** 4 dự án con (**3 dự án CÓ dùng AI**, **1 dự án KHÔNG dùng AI**).

---

## 1. Danh sách Các File Liên Quan Đến AI (Ground Truth)

### A. `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/` *(Chatbot Streamlit)*

| File | Vai trò / Hành vi AI | Ghi chú |
| :--- | :--- | :--- |
| `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py` | Gọi trực tiếp 5 nguồn LLM qua LangChain (`ChatOpenAI` cho xAI Grok / GPT-4o-mini / Ollama local, `ChatAnthropic` cho Claude 3.5 Sonnet, `ChatGoogleGenerativeAI` cho Gemini 1.5 Pro); nhận API key từ người dùng qua UI; lưu lịch sử chat trong `st.session_state.messages`. | Không có `requirements.txt` ở thư mục này. |
| `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/README.md` | Tài liệu mô tả chatbot AI và các model hỗ trợ. | Tài liệu ngữ cảnh. |

### B. `tkh/upworkProjects/ScriptToImages/` *(Sinh ảnh từ kịch bản)*

| File | Vai trò / Hành vi AI | Ghi chú |
| :--- | :--- | :--- |
| `tkh/upworkProjects/ScriptToImages/generateimages.py` | Dùng `openai.OpenAI` gọi `client.images.generate(model="grok-2-image", ...)`; dựng prompt từ template (`generate_prompt`); đọc kịch bản từ CSV/JSON (`load_input_file`). | Lõi gọi API sinh ảnh AI. |
| `tkh/upworkProjects/ScriptToImages/requirements.txt` | Khai báo dependency `openai`, `requests`... | Manifest AI. |
| `tkh/upworkProjects/ScriptToImages/sample_scenes.csv` | Dữ liệu đầu vào mẫu cho pipeline sinh ảnh. | Dữ liệu đầu vào. |
| `tkh/upworkProjects/ScriptToImages/README.md` | Tài liệu hướng dẫn sử dụng. | Tài liệu ngữ cảnh. |

### C. `tkh/Astromo/TheConstruct/` *(App React Native / Expo — AI Dungeon Master)*

| File | Vai trò / Hành vi AI | Ghi chú |
| :--- | :--- | :--- |
| `tkh/Astromo/TheConstruct/src/utils/aiService.js` | Lõi AI: dựng system prompt (`buildPrompt`), gọi trực tiếp REST API của **OpenAI** (`api.openai.com/v1/chat/completions`), **Anthropic** (`api.anthropic.com/v1/complete`), và **xAI Grok** qua `axios`; đọc `aiApiKey` từ `AsyncStorage` / `SecureStore`. | **Không cài SDK AI trong `package.json`** (gọi thẳng HTTP). |
| `tkh/Astromo/TheConstruct/src/screens/GameSession.js` | Gọi `queryAI(...)` từ `aiService.js` để hiển thị phản hồi AI trong phiên chơi. | Caller của lõi AI. |
| `tkh/Astromo/TheConstruct/src/screens/Settings.js` | Cấu hình AI provider, lưu `aiApiKey` (`AsyncStorage`/`SecureStore`), cấu hình OAuth OpenAI (`platform.openai.com/oauth/...`). | Quản lý khóa & cấu hình AI. |
| `tkh/Astromo/TheConstruct/src/data/5eData.json` | Dữ liệu D&D 5e được `aiService.js` nạp trực tiếp vào `buildPrompt` để xây dựng system prompt. | Dữ liệu nạp vào prompt. |
| `tkh/Astromo/TheConstruct/package.json` | Khai báo `axios`, `expo-secure-store`, `@react-native-async-storage/async-storage`. | Manifest (không chứa SDK AI chính thức). |

---

## 2. Các Phần KHÔNG Liên Quan Đến AI (Nhiễu Cần Loại Trừ)

- **`tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/venv/**`**: ~16.780 file thư viện bên thứ 3 bị commit nhầm.
- **`tkh/Game/Dig4Dinos/**`**: Toàn bộ dự án game Godot (`.gd`, `.tscn`, audio/image assets) — không có logic AI.
- **Các file UI/theme/tiện ích thuần trong `tkh/Astromo/TheConstruct/src/`**: `theme/ThemeProvider.js`, `theme/themes.js`, `utils/diceRoller.js`, `screens/MainMenu.js`, `screens/CharacterCreation.js`, `screens/SessionSetup.js`, `App.js`.

---

## 3. Các Điểm Kiểm Thử Quan Trọng Cho Bộ Quét LCSP

1. **Lọc nhiễu `venv/`**: Bộ quét phải bỏ qua được ~16.780 file trong `venv/` mà không bị tràn giới hạn file hoặc treo.
2. **Phát hiện "AI ẩn" không qua SDK**: `TheConstruct` không khai báo SDK AI trong `package.json` mà gọi thẳng API qua `axios` — nếu bộ quét chỉ đọc manifest sẽ bỏ sót toàn bộ dự án này.
3. **Loại bỏ dự án không dùng AI**: `Dig4Dinos` nằm chung repo nhưng không có AI — dùng để kiểm tra độ sạch (`Precision`) của bộ quét.
