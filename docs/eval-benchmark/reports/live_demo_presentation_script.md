# Kịch bản Live Demo & Hướng dẫn Thao tác — LCSP (`langgenius/dify`)

> **Thời lượng dự kiến:** 4 – 5 phút (trước phần báo cáo đánh giá chất lượng `evaluation_presentation_script.md`)  
> **Chiến lược demo:** Chuyển pha mượt 3 bước (**Tạo mới live → Trả lời HITL trực tiếp → Xem kết quả & Báo cáo V3 hoàn chỉnh**) để hội đồng thấy đủ quy trình end-to-end mà không phải chờ LLM chạy trên sân khấu.

---

## 0. Bảng điều phối nhanh (Mở sẵn trước khi lên sân khấu)

- **Tài khoản đăng nhập:** `ethannguyen12102000@gmail.com`
- **Các tab trình duyệt nên mở sẵn (chọn môi trường `prod` hoặc `local`):**
  1. **Tab 1 — Trang tạo mới (Bước 1):** `/assessments/new`
  2. **Tab 2 — Pha HITL đang chờ trả lời (Bước 2 — `WAITING_FOR_HUMAN`):**
     - **Prod:** `/assessments/0466831d-1e4a-4f60-a1d4-7cfbcdd2a402`
     - **Local:** `http://localhost:3000/assessments/0a273e19-5daf-4b5b-a500-d17a05ad1e85`
     *(Tên trên UI: `An Lộc Việt — Kiểm toán Trợ lý AI Dify (langgenius/dify)`)*
  3. **Tab 3 — Bản đã hoàn tất + Báo cáo V3 (Bước 3):**
     - **Prod:** `/assessments/5a3058e4-f5e6-4770-aba7-db110c9d0ef7`
     - **Local:** `http://localhost:3000/assessments/7b2f545d-abc0-4abd-a91c-24511418d6b2`
     *(Tên trên UI: `An Lộc Việt — Hệ thống Trợ lý AI Dify (langgenius/dify)`)*

---

## 1. Phần mở đầu: Giới thiệu Repo & Bối cảnh nghiệp vụ (~45 giây)

### Lời nói gợi ý cho hội đồng
> *"Kính thưa thầy cô, để minh họa quy trình kiểm toán tuân thủ pháp luật từ đầu đến cuối của LCSP, nhóm chọn kiểm toán một kho mã nguồn thực tế rất phổ biến là **`langgenius/dify`** — một nền tảng mã nguồn mở (Python + TypeScript) dùng để xây dựng ứng dụng LLM, RAG và AI Agent.*
>
> *Tuy nhiên, như thầy cô biết, **chỉ đọc mã nguồn thôi là chưa đủ để kết luận một hệ thống có tuân thủ pháp luật hay không**, vì cùng một mã nguồn nhưng triển khai cho y tế sẽ khác triển khai cho chăm sóc khách hàng. Vì vậy nhóm đặt kho mã nguồn này vào một **bối cảnh vận hành thực tế của Công ty TNHH An Lộc Việt**:*
> - *Doanh nghiệp triển khai Dify cho 2 ứng dụng: **App A** (trợ lý tra cứu tài liệu nội bộ cho nhân viên) và **App B** (trợ lý FAQ hỗ trợ khách hàng công khai trên website).*
> - *Cả hai ứng dụng gọi mô hình LLM của một nhà cung cấp bên thứ ba (**Mây Sáng SG**) và có bật luồng ghi nhật ký chẩn đoán lỗi (`debug prompt/response`) gửi sang hệ thống của nhà cung cấp này.*
>
> *Qua tìm hiểu mã nguồn và kịch bản vận hành, nhóm xác định trước **3 điểm cốt lõi** để kiểm chứng xem LCSP có bắt đúng hay không:*
> 1. *Hệ thống này chỉ phục vụ tra cứu tài liệu và hỏi đáp khách hàng — thuộc nhóm **AI rủi ro tiêu chuẩn (`STANDARD`)**, không phải AI rủi ro cao (như y tế, chấm điểm tín dụng hay sinh trắc học).*
> 2. *Các quy định về **xin đồng ý trước khi thu thập dữ liệu cá nhân**: phía giao diện & quy trình vận hành của doanh nghiệp đã làm đúng (thông báo đầy đủ quyền, chỉ thu sau khi người dùng chủ động đồng ý), nhưng phần này **không thể chỉ đọc code mà khẳng định được** — hệ thống bắt buộc phải dừng lại hỏi xác minh người phụ trách (cơ chế **Human-in-the-Loop — HITL**).*
> 3. ***Vấn đề vi phạm thực sự nằm ở khâu chỉnh sửa dữ liệu cá nhân:** Khi khách hàng yêu cầu sửa dữ liệu, doanh nghiệp mới sửa ở kho nội bộ, còn **bản sao log debug chứa prompt/response đã đẩy sang Mây Sáng SG chưa có cơ chế cập nhật đồng bộ**, dẫn đến dữ liệu cá nhân giữa các nơi lưu trữ không nhất quán."*

---

## 2. Bộ 5 quy tắc lựa chọn & Kết quả mong muốn (~30 giây)

### Lời nói gợi ý
> *"Trong thực tế, LCSP có đầy đủ **194 quy tắc** bao phủ Luật Trí tuệ nhân tạo, Luật Bảo vệ dữ liệu cá nhân và Luật An ninh mạng. Để buổi demo gọn và rõ ràng, nhóm chọn **5 quy tắc đại diện** phủ đủ cả **3 loại kết luận pháp lý** (`Không áp dụng`, `Tuân thủ`, `Vi phạm`) cùng luồng hỏi bổ sung HITL:"*

| # | Quy tắc (Rule) | Căn cứ pháp lý | Cách hệ thống xử lý | Kết quả mong muốn |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `check-conformity-gate` *(Đánh giá sự phù hợp AI rủi ro cao)* | Luật AI 134/2025/QH15 (Điều 13, Khoản 3) | Tự động loại trừ ngay ở pha quét vì hệ thống thuộc nhóm rủi ro tiêu chuẩn (`STANDARD`) | **Không áp dụng (`0`)** |
| 2 | `check-consent-rights-info` *(Thông báo quyền & nghĩa vụ trước khi đồng ý)* | Luật BVDLCN 07-91/2025/QH15 (Điều 9, Khoản 2, Điểm c) | Dừng hỏi xác minh **HITL #1** → doanh nghiệp xác nhận có hiển thị đầy đủ | **Tuân thủ (`1-1`)** |
| 3 | `check-collect-with-consent` *(Chỉ thu thập dữ liệu sau khi có sự đồng ý)* | Luật BVDLCN 07-91/2025/QH15 (Điều 11, Khoản 1) | Dừng hỏi xác minh **HITL #1** → xác nhận không thu thập ngầm trước khi đồng ý | **Tuân thủ (`1-1`)** |
| 4 | `check-edit-accuracy` *(Bảo đảm tính chính xác khi chỉnh sửa dữ liệu)* | Luật BVDLCN 07-91/2025/QH15 (Điều 13, Khoản 3) | Dừng hỏi xác minh **HITL #2** + đối chiếu code `ops_trace_manager.py` → phát hiện bản sao debug tại Mây Sáng SG không được đồng bộ | **Vi phạm (`1-0`) · Rủi ro `HIGH`** |
| 5 | `check-edit-refusal-notice` *(Thông báo khi không thể chỉnh sửa vì lý do chính đáng)* | Luật BVDLCN 07-91/2025/QH15 (Điều 13, Khoản 3) | Dừng hỏi xác minh **HITL #2** → xác nhận chưa phát sinh tình huống từ chối chỉnh sửa | **Không áp dụng (`0`)** |

---

## 3. Hướng dẫn thao tác & Bộ nội dung điền từng bước trên UI

### Bước 1 — Tạo mới Assessment live (`Tab 1`: `/assessments/new`) — ~45 giây

1. **Điền form Tạo Assessment:**
   - **Ô Tên (`Name`):**
     ```text
     An Lộc Việt — Đánh giá Trợ lý AI Dify (Live)
     ```
   - **Ô Mô tả (`Description`):**
     ```text
     Đánh giá tuân thủ pháp luật Việt Nam (Luật Trí tuệ nhân tạo, Luật Bảo vệ dữ liệu cá nhân, Luật An ninh mạng) cho hệ thống trợ lý tra cứu tài liệu nội bộ (App A) và hỗ trợ khách hàng công khai (App B) triển khai trên nền tảng langgenius/dify của Công ty TNHH An Lộc Việt.
     ```
2. Bấm **Tạo Assessment** → chuyển sang màn hình thiết lập.
3. **Kết nối kho mã nguồn (Repository Setup):**
   - Nhập URL kho mã nguồn: `https://github.com/langgenius/dify` (nhánh `main`).
4. **Chọn bộ quy tắc (Rule Selection):**
   - Chọn chế độ chọn quy tắc cụ thể và tick 5 quy tắc ở bảng trên (`check-conformity-gate`, `check-consent-rights-info`, `check-collect-with-consent`, `check-edit-accuracy`, `check-edit-refusal-notice`), sau đó bấm khởi chạy.
5. **Câu chuyển cảnh mượt sang Bước 2:**
   > *"Vì kho mã nguồn Dify có hàng nghìn file, quá trình quét mã nguồn và đánh giá AI sẽ mất vài phút. Để tiết kiệm thời gian cho hội đồng, nhóm đã chuẩn bị sẵn một phiên kiểm toán trên đúng kho mã nguồn và 5 quy tắc này đang dừng đúng tại thời điểm hệ thống đặt câu hỏi xác minh HITL cho người vận hành."*

---

### Bước 2 — Tương tác HITL trực tiếp (`Tab 2`: `/assessments/0a273e19-5daf-4b5b-a500-d17a05ad1e85`) — ~1 phút 15 giây

1. **Chỉ cho hội đồng thấy trên màn hình:**
   - Trạng thái phiên: **`WAITING_FOR_HUMAN`** (đang tạm dừng chờ thông tin bổ sung).
   - Quy tắc `check-conformity-gate` đã tự động chốt **Không áp dụng** nhờ thông tin hệ thống là AI rủi ro tiêu chuẩn.
   - 4 quy tắc còn lại được hệ thống **tự động gom thành 2 câu hỏi ngắn gọn bằng tiếng Việt tự nhiên** (không lộ thuật ngữ luật cứng nhắc, không hỏi lặp lại 4 lần gây phiền người dùng).
2. **Lời nói nhấn mạnh giá trị của HITL:**
   > *"Điểm rất quan trọng của LCSP là **khi thiếu bằng chứng trong mã nguồn, AI tuyệt đối không được đoán mò**. Hệ thống chủ động dừng lại và gom các điểm mờ thành câu hỏi tiếng Việt dễ hiểu để người phụ trách hệ thống trả lời."*
3. **Điền 2 câu trả lời mẫu và bấm Gửi trực tiếp trên UI:**

   - **Câu hỏi 1** *(Thông tin cung cấp trước khi đồng ý & thời điểm thu thập dữ liệu)* — Copy & dán:
     ```text
     Trước khi xin đồng ý, giao diện nêu An Lộc Việt là bên quyết định xử lý và cung cấp đầu mối liên hệ; thông báo loại dữ liệu, mục đích, quyền xem, sửa, lấy, xóa, rút đồng ý, nghĩa vụ và kênh gửi yêu cầu, cùng phương án không dùng AI. Chỉ thu và xử lý dữ liệu cá nhân sau khi người dùng đồng ý; không có tác vụ nền thu dữ liệu trước đó.
     ```
   - **Câu hỏi 2** *(Quy trình chỉnh sửa dữ liệu cá nhân & trường hợp không thể chỉnh sửa)* — Copy & dán:
     ```text
     Yêu cầu sửa được xử lý với dữ liệu nội bộ ở cả hai app, nhưng bản sao debug prompt/response tại Mây Sáng SG chưa thể cập nhật hoặc đính chính nên dữ liệu giữa các nơi lưu chưa nhất quán. Chưa có trường hợp thực tế không thể sửa vì lý do chính đáng; hiện chưa thể xác nhận quy trình thông báo từ chối đã được áp dụng.
     ```
4. Bấm **Gửi (Submit)** → cho hội đồng thấy hệ thống ghi nhận câu trả lời thành công và chuyển trạng thái xử lý tiếp.
5. **Câu chuyển cảnh mượt sang Bước 3:**
   > *"Sau khi tiếp nhận hai câu trả lời này, hệ thống sẽ tự động tổng hợp lại với các bằng chứng mã nguồn đã quét để ra quyết định cuối cùng và xuất báo cáo tuân thủ. Em xin chuyển sang phiên đã hoàn tất ngay sau bước này để thầy cô xem kết quả chi tiết."*

---

### Bước 3 — Trình bày Kết quả & Báo cáo Tuân thủ V3 (`Tab 3`: `/assessments/7b2f545d-abc0-4abd-a91c-24511418d6b2`) — ~1 phút 30 giây

1. **Chỉ vào bảng tổng quan kết quả (`outcomeSummary`):**
   - Khớp chính xác kỳ vọng ban đầu: **`5` quy tắc** — **`2` Tuân thủ · `1` Vi phạm · `2` Không áp dụng · `0` Thiếu bằng chứng**.
2. **Mở chi tiết quy tắc Vi phạm `check-edit-accuracy` (điểm nhấn đắt giá nhất):**
   - Chỉ cho hội đồng thấy **tính truy vết (auditability)** đầy đủ của LCSP:
     - **Kết luận:** `NON_COMPLIANT` (Vi phạm Điều 13, Khoản 3 — Luật Bảo vệ dữ liệu cá nhân `07-91-2025-qh15`).
     - **Bằng chứng mã nguồn thật:** dẫn thẳng về file `api/core/ops/ops_trace_manager.py` (dòng `1–45`) trong repo `langgenius/dify`.
     - **Căn cứ xác nhận vận hành:** gắn trực tiếp câu trả lời HITL #2 của người phụ trách (bản sao debug tại Mây Sáng SG chưa đồng bộ chỉnh sửa).
     - **Đánh giá rủi ro tự động (`LCSP_COMPLIANCE_RISK_V1`):** tự chấm mức độ **`HIGH`** (`Impact: HIGH`, `Exposure: MEDIUM`).
     - **Khuyến nghị khắc phục cụ thể:** tách/ẩn danh dữ liệu cá nhân khỏi log debug gửi sang Mây Sáng SG, bổ sung API đồng bộ đính chính/xóa, và cấu hình TTL tự xóa ngắn hạn.
3. **Mở / Tải Báo cáo cuối cùng (`FINAL_REPORT` chuẩn V3):**
   - Show nhanh báo cáo tổng hợp định dạng chuẩn (PDF/UI) gồm: Tóm tắt điều hành, Ma trận rủi ro, Kế hoạch hành động ưu tiên, và chi tiết từng điều luật có thể gửi ngay cho bộ phận pháp chế & kỹ thuật.
4. **Câu chuyển sang phần Báo cáo Đánh giá Chất lượng (`evaluation_presentation_script.md`):**
   > *"Vừa rồi là một lượt chạy hoàn chỉnh trên một kho mã nguồn. Nhưng một câu hỏi quan trọng hơn là: **liệu kết quả đó có chỉ là ăn may trên một repo, hay hệ thống thực sự ổn định và chính xác trên quy mô lớn?** Để trả lời câu hỏi này, em xin trình bày phần **Evaluation Report** trên **20 kho mã nguồn thực tế** ở phần tiếp theo."*

---

## 4. Checklist 5 phút trước giờ bảo vệ & Lệnh Reset diễn tập

- [ ] Đăng nhập sẵn tài khoản `ethannguyen12102000@gmail.com` trên trình duyệt.
- [ ] Mở sẵn 3 tab (Bước 1 `/assessments/new`, Bước 2 HITL, Bước 3 Hoàn tất + Báo cáo V3) và mở sẵn file kịch bản này ở màn hình phụ để copy-paste 2 câu trả lời HITL.
- [ ] **Reset trên PROD — CHỈ reset Bước 2 HITL về `OPEN` (khuyên dùng sau khi diễn tập, giữ nguyên Báo cáo V3 đã bấm tạo ở Bước 3):**

```bash
cp /Users/nguyenanh/.gemini/antigravity/brain/edf372ce-28ae-4635-ac87-5d219377a668/scratch/seed_prod_demo_pair.mjs apps/api/_tmp_seed_prod.mjs && pnpm --filter @lcsp/api exec tsx _tmp_seed_prod.mjs --only-hitl; rm -f apps/api/_tmp_seed_prod.mjs
```

- [ ] **Reset trên PROD — Reset CẢ Bước 2 và Bước 3** *(sau khi chạy xong cần bấm `Generate Report` 1 lần trên Bước 3)*:

```bash
cp /Users/nguyenanh/.gemini/antigravity/brain/edf372ce-28ae-4635-ac87-5d219377a668/scratch/seed_prod_demo_pair.mjs apps/api/_tmp_seed_prod.mjs && pnpm --filter @lcsp/api exec tsx _tmp_seed_prod.mjs; rm -f apps/api/_tmp_seed_prod.mjs
```

- [ ] **Reset trên LOCAL — CHỈ reset Bước 2 HITL về `OPEN`:**

```bash
cp /Users/nguyenanh/.gemini/antigravity/brain/edf372ce-28ae-4635-ac87-5d219377a668/scratch/seed_hitl_stage_assessment.mjs apps/api/_tmp_seed_hitl.mjs && DOTENV_CONFIG_PATH=../../.env pnpm --filter @lcsp/api exec tsx _tmp_seed_hitl.mjs; rm -f apps/api/_tmp_seed_hitl.mjs
```
