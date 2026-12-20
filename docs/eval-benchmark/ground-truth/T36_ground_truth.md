# Ground Truth — T36 (`myshell-ai/OpenVoice`)

- **Repository:** https://github.com/myshell-ai/OpenVoice
- **Stack:** Python / PyTorch / Voice Cloning & TTS
- **Bản chất AI:** Nhân bản giọng nói (ToneColorConverter) & tổng hợp giọng nói (BaseSpeakerTTS).

## 1. File / Module Lõi Liên Quan Đến AI (Ground Truth)

| File / Module | Vai trò AI |
| :--- | :--- |
| `openvoice/api.py` | API chính `BaseSpeakerTTS` và `ToneColorConverter`. |
| `openvoice/se_extractor.py` | Trích xuất speaker embedding từ audio mẫu. |
| `openvoice/models.py`, `openvoice/attentions.py`, `openvoice/modules.py` | Kiến trúc mạng neural PyTorch. |
| `openvoice/openvoice_app.py` | Ứng dụng web Gradio gọi model voice cloning. |
| `demo_part1.ipynb`, `demo_part2.ipynb`, `demo_part3.ipynb` | Notebook chạy demo voice cloning. |
| `requirements.txt`, `setup.py` | Khai báo `torch`, `torchaudio`, `whisper`, `librosa`... |

## 2. Phần KHÔNG Liên Quan / Nhiễu Cần Loại Trừ

- `docs/**`, `resources/**` (audio mẫu), `LICENSE`
