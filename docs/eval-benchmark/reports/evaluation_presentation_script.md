# Kịch bản Thuyết trình: System Evaluation & Benchmark Report (3–4 phút)

> **Tên gọi trên Slide / Tiêu đề:** **System Evaluation & Benchmark Report** *(nói gọn: **Evaluation Report** — Báo cáo Đánh giá Hệ thống)*
> **Vị trí:** Ngay sau phần **Demo Live**.
> **Thời lượng:** **3 phút 30 – 4 phút** (~580 từ lời thoại, ngôn ngữ tự nhiên, dễ hiểu với cả thầy cô không đi sâu kỹ thuật).
> **Trang mở khi nói:** `lcsp_20repos_benchmark_report.html` (Netlify) + mở nhanh 1 trang chi tiết (`T31` hoặc `T02`).

---

## 1. Timeline & Thao tác màn hình (3 phút 50 giây)

| Mốc | Nội dung | Thao tác trên màn hình |
|---|---|---|
| **0:00 – 0:40** | Chuyển tiếp từ Demo + **Giới thiệu khung 4 Trụ cột** (3 trụ cột chất lượng + 1 trụ cột vận hành) | Mở trang báo cáo tổng (Mục 1 Overview) |
| **0:40 – 1:25** | Cách xây dựng bộ 20 dự án chuẩn & miếng hài **Silver / Copper Dataset** | Chỉ nhanh cột `Lĩnh vực` và nhãn `HIGH` / `STD` |
| **1:25 – 1:45** | Giải thích siêu gọn 3 thước đo (`Precision · Recall · F1 / Macro-F1`) | Dừng ngay ở 3 thẻ Overview (Mục 1) |
| **1:45 – 3:05** | Trình bày kết quả 4 Trụ cột bằng ngôn ngữ dễ hiểu | Lướt Mục 1 Overview → Mục 2 Biểu đồ → Mục 3 cột `IE` → Mục 5 Hiệu năng |
| **3:05 – 3:50** | Minh bạch kiểm chứng + Hạn chế & Chốt phần | Bấm nhanh 1 nút `fx` + mở `Chi tiết ↗` (`T31` hoặc `T02`), quay lại Overview chốt |

---

## 2. Kịch bản lời thoại chính *(Dễ hiểu, hạn chế thuật ngữ kỹ thuật)*

### Phần 1 — Mở đầu & Giới thiệu khung 4 Trụ cột *(~40 giây)*
> *"Vừa rồi nhóm em đã demo trực tiếp hệ thống chạy trên một dự án. Tuy nhiên, chạy tốt trên 1 ca demo là chưa đủ để kết luận chất lượng của một hệ thống kiểm toán AI. Vì vậy nhóm đã thực hiện một **Evaluation Report** — báo cáo đánh giá tổng thể trên **20 dự án thực tế**."*
>
> *"Để đánh giá toàn diện, nhóm em chia hệ thống thành **4 trụ cột chính**:*
> - *Trước tiên là **3 trụ cột về chất lượng chuyên môn**, đi đúng theo luồng làm việc của hệ thống: **(1) Tìm đúng phần AI trong mã nguồn**, **(2) Chọn đúng những điều luật áp dụng cho dự án đó**, và **(3) Chấm đúng tuân thủ hay vi phạm kèm bằng chứng thật, không bịa đặt**.*
> - *Và **trụ cột thứ 4** là về **hiệu năng vận hành thực tế**: tốc độ xử lý, bài toán tối ưu chi phí AI và độ ổn định khi gặp sự cố."*

---

### Phần 2 — Cách xây dựng tập dữ liệu & Miếng hài "Silver / Copper Dataset" *(~45 giây)*
> *"Để có đáp án chuẩn đối chiếu cho 20 dự án mã nguồn mở từ GitHub (tổng cộng hơn 50.000 file), có một thực tế là: nhiều quy định pháp lý như thời hạn lưu trữ dữ liệu hay quy trình tiếp nhận khiếu nại nằm ở **cách doanh nghiệp vận hành**, không nằm trong code. Vì không thể biết các doanh nghiệp ngoài đời vận hành thế nào, nhóm đã xây dựng cho mỗi dự án một **hồ sơ kịch bản vận hành chuẩn hóa** bám sát đúng chức năng thật của mã nguồn đó, rồi tự đối chiếu gán nhãn toàn bộ **194 điều luật**."*
>
> *(Cười nhẹ, nhìn hội đồng)*
> *"Thú thật với thầy cô, ở các tập đoàn lớn có cả đội ngũ luật sư và chuyên gia dán nhãn chéo, họ gọi đây là **Golden Dataset**. Còn nhóm chúng em tự lượng sức mình, chưa dám nhận là 'Vàng' đâu ạ — nhóm chỉ dám khiêm tốn gọi là **'Silver Dataset'**, thậm chí anh em hay đùa vui là **'Copper Dataset'** thôi. Nhưng điểm nhóm tự tin là **tính đa dạng và minh bạch**: 20 dự án phủ đủ cả **7 hệ thống rủi ro cao** (như y tế, tín dụng, tuyển dụng, giám sát thi cử, nhận diện khuôn mặt chấm công), **13 hệ thống tiêu chuẩn**, và cố tình đưa vào **1 dự án hoàn toàn không dùng AI (`T32`)** để thử xem hệ thống có tự 'tưởng tượng' ra AI hay không — đồng thời kiểm tra xem hệ thống có tiếp tục chấm đúng phần còn lại hay không, **vì bộ 194 điều luật của LCSP không chỉ có Luật Trí tuệ nhân tạo mà còn bao gồm Luật Bảo vệ dữ liệu cá nhân và Luật An ninh mạng — những luật này vẫn áp dụng cho mọi phần mềm có thu thập, xử lý dữ liệu người dùng, dù có AI hay không**."*

---

### Phần 3 — Giải thích nhanh 3 thước đo ở phần Overview *(~25 giây)*
*(Chỉ vào 3 thẻ ở Mục 1 Overview)*
> *"Trước khi đọc điểm số, em xin lấy một ví dụ nhanh cho 3 thước đo chính trên màn hình:*
> - ***Precision** trả lời câu hỏi **“đã chỉ ra thì có đúng thật không?”** — ví dụ hệ thống chọn ra 10 điều luật mà 9 điều đúng thật thì Precision là 90%, nghĩa là rất ít báo oan.*
> - ***Recall** trả lời câu hỏi **“có tìm đủ hết không?”** — ví dụ thực tế có 10 điều luật cần kiểm tra mà hệ thống bắt được 9 điều thì Recall là 90%, nghĩa là rất ít bỏ sót.*
> - ***F1** là điểm **cân bằng cả hai yếu tố trên** để tránh việc 'ăn gian' (ví dụ chọn bừa tất cả để đạt Recall 100% nhưng lại báo nhầm hàng loạt). Riêng ở Module 2 nhóm dùng **Macro-F1** để chấm công bằng cả hai chiều: vừa **chọn đúng luật Áp dụng**, vừa **loại đúng luật Không áp dụng**."*

---

### Phần 4 — Kết quả 4 Trụ cột *(~1 phút 20 giây)*

1. **Trụ cột 1 — Quét mã nguồn tìm AI (Module 1):**
   > *"Ở **Trụ cột 1**, bộ quét chạy hoàn toàn tự động, **không tốn chi phí gọi AI**, xử lý hơn 50.000 file trong chưa đầy 1 giây. Hệ thống nhận diện chính xác **20/20 dự án (`100%`)** — nhận ra đúng cả dự án không dùng AI. Ở mức tìm đúng từng file lõi AI, hệ thống đạt độ phủ **92.0%** và điểm cân bằng **F1 `88.0%`**."*

2. **Trụ cột 2 — Lọc phạm vi 194 điều luật (Module 2):**
   > *"Sang **Trụ cột 2**, từ 194 điều luật pháp lý, hệ thống lọc ra những luật thật sự áp dụng cho từng dự án với độ chính xác **94.9%** (rất ít báo oan) và điểm cân bằng hai chiều **Macro-F1 đạt `89.9%`**."*

3. **Trụ cột 3 — Chấm tuân thủ, Chống bịa đặt & Hỏi bổ sung người dùng (Module 3 + HITL):**
   *(Cuộn nhẹ xuống Mục 3, chỉ vào cột `IE`)*
   > *"Điểm đáng chú ý nhất nằm ở **Trụ cột 3**. Nếu chỉ đọc hồ sơ ban đầu mà chưa soi mã nguồn, vẫn còn khoảng **41%** điều luật bị thiếu thông tin chưa chốt được. Khi hệ thống tự đọc sâu vào mã nguồn thật, tỉ lệ thiếu thông tin giảm mạnh xuống chỉ còn **11.8%**."*
   >
   > *"Với 11.8% còn lại — vốn là các quy trình nằm ngoài mã nguồn — thay vì đoán bừa, hệ thống tự gom thành trung bình khoảng **5 câu hỏi tiếng Việt đời thường** để hỏi trực tiếp người dùng qua tối đa 2 lượt, hoàn toàn không để lộ thuật ngữ lập trình hay mã luật nội bộ (`0/105` lỗi).*
   > *Kết quả cuối cùng: **cả 20/20 dự án được chốt sạch 0% điều luật bỏ ngỏ**, độ chính xác tuyệt đối cả 3 mức (Vi phạm / Tuân thủ / Không áp dụng) đạt **`86.0%`**, bắt trúng **`81.5%`** vi phạm thật, và đặc biệt **100% trích dẫn mã nguồn (`42/42`) đều có thật trên file — không hề bịa đặt**."*

4. **Trụ cột 4 — Hiệu năng vận hành, Chi phí & Độ ổn định:**
   *(Cuộn xuống Mục 5 — Trụ cột 4)*
   > *"Cuối cùng ở **Trụ cột 4**: thay vì dùng mô hình AI đắt nhất để chấm cả 194 điều luật, hệ thống phân tầng từ nhanh đến kỹ và chỉ đẩy **7.2% điều luật thật sự khó** lên mô hình cao cấp nhất — giúp **tiết kiệm hơn 92% chi phí**. Thời gian chạy tự động trung bình khoảng **10 phút** mỗi dự án. Ngoài ra, trong quá trình thử nghiệm, khi một nhánh lọc nhanh ở dự án **`T34`** gặp lỗi mạng, hệ thống tự động chuyển sang chế độ kiểm tra đầy đủ nên không bị lỗi hay bỏ sót luật, vẫn đạt độ chính xác **`88.0%`**."*

---

### Phần 5 — Minh bạch kiểm chứng & Chốt phần *(~40 giây)*
*(Bấm nhanh 1 nút `fx` trên Overview, rồi mở nhanh `Chi tiết ↗` của `T31` hoặc `T02`)*
> *"Toàn bộ báo cáo này nhóm đã đưa lên web và tính toán tự động 100% từ dữ liệu gốc: thầy cô có thể bấm nút **`fx`** để xem cách tính từng con số, hoặc bấm vào bất kỳ dự án nào để kiểm tra trực tiếp bảng đối chiếu, kịch bản vận hành, trích dẫn mã nguồn và nội dung các câu hỏi hỏi người dùng."*
>
> *"Nhóm cũng thẳng thắn ghi nhận 2 hướng cải thiện tiếp theo: kiểm thử phần hỏi-đáp với người dùng doanh nghiệp ngoài thực tế, và tối ưu thêm tốc độ xử lý ở bước chấm song song. Phần báo cáo đánh giá hệ thống của nhóm em xin dừng tại đây, rất mong nhận được câu hỏi từ hội đồng ạ!"*

---

## 3. Phụ lục "Phao" Q&A *(Chỉ dùng khi thầy cô hỏi sâu kỹ thuật)*

| # | Câu hỏi chuyên sâu từ hội đồng | Trả lời ngắn gọn (1–2 câu) |
|---|---|---|
| **1** | *Tại sao Module 1 dùng `F1` mà Module 2 lại dùng `Macro-F1`?* | Module 1 tìm số ít file lõi AI trong hàng nghìn file thường nên chỉ tính `F1` của lớp file AI (tránh điểm ảo từ 99% file thường). Module 2 phân loại 194 luật mà cả `Áp dụng (1)` và `Không áp dụng (0)` đều quan trọng ngang nhau nên dùng `Macro-F1`. |
| **2** | *Tại sao `T37, T38` đều là sinh trắc học mà xếp `STD`, còn `T18` là `HIGH`?* | Theo Luật AI / EU AI Act Annex III, `T37, T38` chỉ là **xác minh `1:1` tự nguyện** (check-in sự kiện, có lựa chọn QR) nên thuộc `STD`; còn `T18` là **nhận dạng `1:N`** dùng để **chấm công tính lương người lao động** nên thuộc nhóm rủi ro cao (`HIGH`). |
| **3** | *Tại sao nhiều dự án có `Code Cit = 0/0`?* | Vì phần lớn điều luật thiếu bằng chứng ở Phase 3 là quy trình ngoài code (hợp đồng dữ liệu, lưu trữ 730 ngày, quy trình xóa dữ liệu) nên AI trích dẫn hồ sơ vận hành (`1,096` Fact citations); hệ thống cấm AI viện dẫn bừa code không liên quan nên `0/0` nghĩa là `0` bịa đặt. |
| **4** | *`IE` là chưa phân biệt được `1` với `0`, hay `1-0` với `1-1`?* | `IE` (*Insufficient Evidence*) là **đã biết luật CÓ áp dụng (`1`)**, nhưng chưa đủ bằng chứng để chốt **Vi phạm (`1-0`)** hay **Tuân thủ (`1-1`)**. |
| **5** | *Hệ thống phân tầng model cụ thể như thế nào?* | Module 1 không dùng LLM (`0` token); Module 2 dùng phễu `Haiku Gate → Sonnet P1 (loại sớm) → Sonnet P2 (chấm song song)`; Module 3 dùng `Sonnet` đọc code + `HITL`, còn `Opus` chỉ dùng cho đúng `~7.2%` điều luật khó nhất. |
| **6** | *`T34` lỗi 3 shard mà sao vẫn ra `88.0%`?* | 3 shard lỗi ở `T34` nằm ở tầng lọc tắt tiết kiệm chi phí `P1`. Khi `P1` lỗi mạng, cơ chế Fail-Safe hủy lọc tắt và đẩy đủ `194/194` luật sang tầng chấm chính `P2` — chỉ tăng nhẹ `Opus Esc` lên `17%` nhưng bảo toàn trọn vẹn độ chính xác. |
| **7** | *Dự án `T32` không dùng AI thì hệ thống có tiếp tục chấm không?* | **Có!** Vì bộ 194 điều luật của LCSP không chỉ có Luật Trí tuệ nhân tạo mà còn gồm Luật Bảo vệ dữ liệu cá nhân và Luật An ninh mạng — vẫn áp dụng cho mọi phần mềm xử lý dữ liệu người dùng. Trên `T32`, hệ thống nhận diện đúng `No-AI`, tự loại sạch 138 luật AI về `0`, chỉ chấm 54 luật dữ liệu/an ninh mạng và đạt **`93.2%`** (cao nhất cả 20 dự án). |

---

## 4. Phao giải thích các điểm "đột biến thấp nhất" (`Min` Outliers) trên biểu đồ

Khi hội đồng nhìn thấy đường nét đứt đỏ **`Min`** trên 3 biểu đồ và hỏi *"Tại sao dự án này tụt sâu thế?"*, bạn trả lời thẳng theo đúng 3 ca sau — vừa trung thực, vừa chứng minh bạn hiểu sâu từng dòng số liệu:

| Biểu đồ | Điểm thấp nhất (`Min`) | Nguyên nhân thật | Điểm gỡ cực mạnh (nói ngay câu sau) |
|---|---|---|---|
| **Module 1 (Quét Repo)** | **`T40`** (`langgenius/dify` · `F1 = 26.1%`) | `Dify` là nền tảng rất lớn (~13.900 file) dùng kiến trúc **Plugin RPC động** — code lõi không import trực tiếp SDK AI mà gọi gián tiếp qua plugin tách rời, nên bộ quét tĩnh 0-token chỉ bắt được một phần file đầu mối. | Dù `M1` chỉ `26.1%`, nó vẫn nhận diện đúng `T40` là dự án AI và cấp đủ đầu mối để **M2 & M3 đạt cực cao: `M2 Macro-F1 = 94.8%`, `Final 3-Class = 89.1%`, bắt trúng `95.5%` vi phạm thật** → chứng minh hệ thống không bị "đổ domino" vì M1. |
| **Module 2 & Module 3** | **`T48`** (`img2dataset` · `M2 = 81.1%`, `M3 = 72.9%`) | Đây là công cụ **pipeline xử lý dữ liệu huấn luyện (Big Data)** chứ không phải app cho người dùng cuối — nằm ở "vùng xám" pháp lý giữa nhiều nhóm luật nên AI có xu hướng chấm chặt/dư ở ranh giới `1` và `0`. | Dù điểm 3 nhãn thấp nhất (`72.9%`), `T48` vẫn **bắt trúng `90.9%` vi phạm thật (`10/11` lỗi)** và sạch `0.0% IE` — tức hệ thống ưu tiên **an toàn, không bỏ sót vi phạm**. |
| **E2E Recall (1-0)** | **`T26`** (`openpilot` · `E2E 1-0 = 50.0%`) | Là hệ thống **xe tự hành chạy nhúng (edge/C++)**, một số điều luật liên quan quản lý dữ liệu tài xế bị loại nhầm từ bước M2 (`Recall M2 = 69.3%`) nên M3 không chấm lại được. | Trên các luật M2 đã giữ lại, M3 chấm cực chuẩn (**`Comp Macro-F1 = 95.7%`**). Đây là điểm nhóm ghi nhận rõ để cải thiện thêm Recall ở M2 cho nhóm thiết bị nhúng. |
