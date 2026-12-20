# Manual Ground Truth (Phase 1) — `credit_score_engine` (`T07`, thay thế `T10` rỗng)

- **Repository:** `https://github.com/Kowshik-18/credit_score_engine`
- **Commit SHA:** `132b5d796b32bf2f4454990b64df7d0435e28161`
- **Tổng số file được quét:** `49`
- **Ghi chú:** `T10` (`manavpatel571/Automated-Loan-Approval-Prediction-with-Django-and-ML`) chỉ chứa 1 file `LICENSE` (rỗng) nên được thay thế bằng `T07` cùng nhóm `Credit / finance` (Django + ML).

## 1. File mã nguồn AI cốt lõi (Ground Truth — 5 files)

| File | Vai trò AI | Phase 1 Scanner |
| :--- | :--- | :---: |
| `loan_app/views.py` | Nạp và chạy dự đoán bằng mô hình ML đã serialize (pickle/joblib). | **TP** |
| `loan_app/urls.py` | Route Django gọi trực tiếp `loan_app/views.py`. | **TP** |
| `loan_prediction_upay/urls.py` | Root URL router kết nối `loan_app/urls.py`. | **TP** |
| `Models/Upay_Data_Creation/Upay/Upay_Loan_System_Model.ipynb` | Notebook huấn luyện mô hình chấm điểm tín dụng (`scikit-learn`). | **TP** |
| `Models/Upay_Data_Creation/Upay/UPAY Test Code.ipynb` | Notebook kiểm thử mô hình (`scikit-learn`, deserialize model). | **TP** |

## 2. Kết quả đo lường Phase 1 (`T07`)
- **Repo-level AI detection:** **TP (PASS)**
- **File-level (core AI code):** `TP=5, FP=0, FN=0` → **Precision `100.0%`**, **Recall `100.0%`**, **F1 `100.0%`**
