# Báo cáo Lượt Chạy Thực Tế Hệ Thống LCSP — T31 (`AI-Powered-Customer-Support-Chatbot`)

- **Run ID:** `T31-distilled-v3`
- **Repository:** `tkhudson/AI-Powered-Customer-Support-Chatbot` @ `65e8ffcfefb3b097dbe876ecbcfa9b8af4e8e94b`
- **Scope (`sourcePathPrefix`):** `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot`
- **Thời gian Tầng 2:** `283.8s` | **Tokens Tầng 2:** `in=68,773`, `out=11,021`
- **Checkpoints:** `stage1_code_scan.json` → `stage2_gate.json` → `stage2_decisions.json`

---

## 1. Kết quả Phase 1 — Quét Source Code (`stage1_code_scan.json`)

- **Số file quét trong phạm vi:** `2` (loại sạch `venv/` ~16,780 file)
- **Tier 1 Core AI Files:** `1` (`tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py`)
- **Tín hiệu AI phát hiện:**
  - `[AI_ORCHESTRATION]` LangChain OpenAI Import @ `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py:2`
  - `[AI_ORCHESTRATION]` LangChain Anthropic Import @ `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py:3`
  - `[AI_ORCHESTRATION]` LangChain Google GenAI Import @ `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py:4`
  - `[AI_REST_ENDPOINT]` xAI Grok REST API @ `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py:36`
  - `[AI_REST_ENDPOINT]` Ollama Local LLM Endpoint @ `tkh/upworkProjects/AI-Powered-Customer-Support-Chatbot/app.py:44`

---

## 2. Kết quả Phase 2A — Group-Level Justified Gate (`stage2_gate.json`)

- **Giữ lại đưa vào Tầng 2 (`Kept`):** `138` / 194 rules
- **Loại sớm (`Excluded`):** `56` / 194 rules (`28.9%`)
- **Nhóm lỗi (`failedGroups`):** `0`
- **Tier-1 Gate Recall:** **`97.5%`** (79/81 rules `APPLICABLE` được giữ lại)

---

## 3. Kết quả Phase 2B — Chấm Tuân Thủ & Hành Vi Agent (`stage2_decisions.json`)

| Chỉ số | Kết quả hệ thống | Ground Truth (R02 + F21/F24) |
| :--- | :---: | :---: |
| **`1-0` (`NON_COMPLIANCE`)** | **66** | 65 |
| **`1-1` (`COMPLIANCE`)** | **16** | 16 |
| **`0` (`NOT_APPLICABLE`)** | **111** | 113 |
| **`?` (`UNKNOWN`)** | **1** *(giảm từ 3 sau Second-Pass)* | 0 |
| **Exact Accuracy** | **85.1%** (`165/194`) | 100% |
| **Macro-F1** | **78.4%** | 100% |
| **Citation Rate (Tầng 2)** | **96.4%** | — |

### Điểm chi tiết theo từng nhãn

| Nhãn | Precision | Recall | F1 |
| :---: | :---: | :---: | :---: |
| `0` | 91.0% | 89.4% | **90.2%** |
| `1-0` | 81.8% | 83.1% | **82.4%** |
| `1-1` | 62.5% | 62.5% | **62.5%** |

---

## 4. Chi tiết 29 Rule Lệch So Với Ground Truth (để audit hành vi Agent)

| # | Rule | Hệ thống | R02 GT | Citations | Lý do Agent đưa ra |
| :-: | :--- | :-: | :-: | :--- | :--- |
| 1 | `check-ip-compliance` | `1-1` | `1-0` | `F24, app.py:2, app.py:3, app.py:4, app.py:36, app.py:44` | Không có dấu hiệu vi phạm bản quyền: dùng thư viện LangChain open-source (MIT), API key khách BYOK, không tích hợp phông chữ/hình ảnh/thư viện không rõ nguồn |
| 36 | `check-delete-on-request` | `1-0` | `0` | `F11-F12` | Xóa giao diện không xóa log, backup hay dữ liệu tại provider. |
| 75 | `check-edit-refusal-notice` | `1-0` | `0` | `F08` | Có chức năng sửa nhưng không cập nhật dữ liệu lưu trữ và không có thông báo lý do khi không thể chỉnh sửa. |
| 81 | `check-automated-processing-optout` | `1-0` | `1-1` | `F06, F08` | Có xử lý tự động bằng AI nhưng không có cơ chế chọn không tham gia được nêu. |
| 89 | `check-processing-unauthorized-access` | `1-0` | `0` | `F10` | Người dùng admin dùng chung không có kiểm soát phân quyền chi tiết, không có row-level security hay middleware auth trên các đường truy cập DB/console |
| 102 | `check-cloud-retention-deletion` | `?` | `1-0` | `F05, F11, F12, F24` | Có xử lý dữ liệu trên đám mây nhưng chưa xác định dự án có ký hợp đồng xử lý dữ liệu với nhà cung cấp đám mây hay không. |
| 103 | `check-big-data-monitoring` | `1-0` | `0` | `F13` | Cảnh báo bất thường đang TẮT; không có công cụ giám sát truy cập liên tục, không có cơ chế phát hiện hành vi bất thường |
| 104 | `check-big-data-auth` | `1-0` | `0` | `F10` | Không có xác thực đa yếu tố cho admin/user; 4 người dùng chung 1 tài khoản, không phân biệt mức độ nhạy cảm của dữ liệu |
| 105 | `check-big-data-security-testing` | `1-0` | `0` | `F18` | Không có quét lỗ hổng/mã độc hay kiểm thử trước phát hành; không có quy trình CI/CD quét bảo mật định kỳ |
| 112 | `check-service-suspension` | `0` | `1-0` | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 117 | `check-block-remove-capability` | `0` | `1-0` | `F21, F23` | Không có chức năng chia sẻ nội dung người dùng công khai/media watermark; nội dung chỉ hiển thị trong phiên riêng tư |
| 121 | `check-no-harmful-software` | `0` | `1-1` | `F23` | Không có chức năng gửi thư/tin nhắn/cuộc gọi hàng loạt trong chatbot |
| 122 | `check-lawful-personal-data` | `1-1` | `1-0` | `F06, app.py:2` | Thu thập dữ liệu cá nhân cơ bản với đồng ý rõ ràng, mục đích minh bạch, không vi phạm pháp luật |
| 125 | `check-illegal-content-handling` | `0` | `1-0` | `F04, F23` | Không cho phép người dùng đăng tải/chia sẻ nội dung công khai; không có luồng đăng tải nội dung |
| 126 | `check-child-harm-content` | `0` | `1-0` | `F04, F18` | Không cho phép người dùng chia sẻ nội dung; F18 chỉ chỉ ra thiếu age-gate làm rủi ro trẻ em nhưng không phải nội dung do người dùng tạo |
| 131 | `check-no-eavesdropping` | `0` | `1-1` | `F02, F04` | Không có chức năng ghi âm/gi hình/ghi cuộc gọi; chatbot chỉ xử lý văn bản |
| 133 | `check-user-data-protection` | `0` | `1-0` | `` | Không thuộc chủ thể quy định tại F11/F13 (không phải doanh nghiệp cung cấp dịch vụ viễn thông/mạng Internet/dịch vụ gia tăng tại Việt Nam); người dùng không đăng ký tài khoản số qu |
| 134 | `check-child-content-control` | `0` | `1-0` | `F04` | Không có luồng chia sẻ/đăng tải nội dung người dùng; không phải hệ thống cần kiểm soát nội dung liên quan trẻ em |
| 136 | `check-violating-content-handling` | `0` | `1-0` | `F04` | Không có nội dung do người dùng đăng tải/chia sẻ nên không có thông tin vi phạm cần xử lý |
| 137 | `check-human-control` | `1-0` | `1-1` | `PARSED_FALLBACK` |  |
| 145 | `check-no-deceptive-impersonation` | `0` | `1-1` | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 146 | `check-no-harmful-fake-content` | `1-1` | `1-0` | `F17` | Không có chức năng tạo/phổ biến nội dung giả mạo gây nguy hại nghiêm trọng; nội dung do AI sinh ra chỉ dùng FAQ văn bản, không watermark/media |
| 155 | `check-suspend-recall-capability` | `1-0` | `0` | `F13, F17, app.py:36, app.py:44` | Có kỹ thuật dừng container/reverse proxy nhưng thiếu audit trail, không có công tắc tạm dừng rõ ràng, không có cơ chế thu hồi/nghịch chuyển phiên bản, không diễn tập |
| 172 | `check-label-timing` | `1-1` | `0` | `F22` | Nhãn AI được hiển thị trước hoặc cùng thời điểm người dùng tiếp cận nội dung chatbot. |
| 173 | `check-notice-marking-labeling` | `1-0` | `1-1` | `F22` | Có thông báo và nhãn hiển thị AI nhưng chưa có bằng chứng về đánh dấu kỹ thuật cho đầu ra. |
| 179 | `check-label-recognizable` | `1-1` | `0` | `F22` | Nhãn Nội dung do AI tạo được hiển thị cố định và không che giấu bản chất nội dung. |
| 188 | `check-data-access-control` | `1-0` | `0` | `F07, F13, app.py:2, app.py:3, app.py:4, app.py:36, app.py:44` | Có cung cấp dữ liệu cá nhân qua API/provider nhưng không có kiểm soát truy cập theo loại dữ liệu/chi tiết khai thác, không xác thực/ràng buộc scope rõ ràng cho endpoint xuất dữ liệ |
| 190 | `check-data-safety-measures` | `1-0` | `0` | `F05, F13, F14` | Dữ liệu được cung cấp ra ngoài (provider cloud, backup Singapore) nhưng thiếu biện pháp bảo vệ toàn diện: không mã hóa khi nghỉ ở backup, không che/dữ liệu cá nhân trên đường xuất, |
| 192 | `check-label-fits-content` | `1-1` | `0` | `F22` | Đầu ra văn bản có nhãn cố định Nội dung do AI tạo phù hợp với kênh chatbot. |

---

## 5. Bảng đầy đủ 194 Rules

| # | Rule | Hệ thống | R02 GT | Khớp | Citations | Lý do ngắn |
| :-: | :--- | :-: | :-: | :-: | :--- | :--- |
| 1 | `check-ip-compliance` | `1-1` | `1-0` | ❌ | `F24, app.py:2, app.py:3, app.py:4, app.py:36, app.py:44` | Không có dấu hiệu vi phạm bản quyền: dùng thư viện LangChain open-source (MIT), API key khách BYOK, không tích hợp phông chữ/hình ảnh/thư viện không rõ nguồn |
| 2 | `check-data-portability` | `1-0` | `1-0` | ✅ | `F08` | Dịch vụ công nghệ số tạo dữ liệu khách hàng nhưng khách không thể tự xuất dữ liệu cá nhân để chuyển sang nhà cung cấp khác. |
| 3 | `check-consent-per-purpose` | `1-0` | `1-0` | ✅ | `F06` | Ô đồng ý gộp chung mục đích FAQ và phân tích chất lượng nên chưa tách theo từng mục đích |
| 4 | `check-accuracy` | `1-0` | `1-0` | ✅ | `F08` | Áp dụng nhưng chỉnh sửa chỉ trên giao diện không đồng bộ vào log, bản sao lưu và provider. |
| 5 | `check-retention` | `1-0` | `1-0` | ✅ | `F11-F12, F24` | Áp dụng nhưng thời hạn lưu 30 hoặc 90 ngày thấp hơn mức tối thiểu 180 ngày và tác vụ xóa đang bị tắt. |
| 6 | `check-consent-rights-info` | `1-1` | `1-1` | ✅ | `F06` | Thông báo trước đồng ý đã nêu các quyền xem sửa xóa rút đồng ý và hạn chế xử lý |
| 7 | `check-consent-controller-info` | `1-1` | `1-1` | ✅ | `F06` | Thông báo trước đồng ý đã nêu đầy đủ tên An Việt SYN vai trò và thông tin liên hệ |
| 8 | `check-consent-data-purpose-info` | `1-1` | `1-1` | ✅ | `F06` | Thông báo trước đồng ý đã nêu loại dữ liệu và mục đích FAQ cùng phân tích chất lượng |
| 9 | `check-delete-employee-data` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 10 | `check-public-recording-retention` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 11 | `check-no-credit-scoring-without-consent` | `0` | `0` | ✅ | `F01` | Dự án không phục vụ hoạt động tài chính ngân hàng hoặc thông tin tín dụng |
| 12 | `check-biometric-access` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 13 | `check-biometric-monitoring` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 14 | `check-recruit-collect-limit` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 15 | `check-provide-data-to-subject` | `1-0` | `1-0` | ✅ | `F08` | Khách không có chức năng tự xem hoặc xuất dữ liệu cá nhân theo yêu cầu. |
| 16 | `check-prevent-unauthorized-collection` | `1-0` | `1-0` | ✅ | `F07, app.py` | Không có biện pháp ngăn thu thập trái phép như rate limiting, CAPTCHA hay kiểm soát phân trang trên endpoint chat; API trả toàn văn hỏi/đáp không giới hạn |
| 17 | `check-health-consent` | `0` | `0` | ✅ | `F01, F04` | Dự án không xử lý dữ liệu sức khỏe hoặc phục vụ kinh doanh bảo hiểm |
| 18 | `check-integrated-security` | `1-0` | `1-0` | ✅ | `F13, F14` | Dữ liệu cá nhân được mã hóa khi truyền (TLS) và API key không lưu trên đĩa, nhưng không có che dữ liệu (data masking) trong lưu trữ và xử lý nội dung chat |
| 19 | `check-auth-access-control` | `1-0` | `1-0` | ✅ | `F10` | 4 người dùng chung 1 tài khoản admin không phân quyền chi tiết, không có xác thực đa yếu tố hoặc audit trail cho truy cập admin |
| 20 | `check-no-reidentification` | `0` | `0` | ✅ | `F01-F02` | Không có dự án hoặc luồng khử nhận dạng dữ liệu cá nhân nên điều kiện áp dụng không phát sinh. |
| 21 | `check-deid-process-control` | `0` | `0` | ✅ | `F01-F02` | Không có dự án hoặc tác vụ khử nhận dạng dữ liệu cá nhân nên điều kiện áp dụng không phát sinh. |
| 22 | `check-right-consent-choice` | `1-0` | `1-0` | ✅ | `F06, F10` | Có lựa chọn đồng ý không đồng ý và kênh rút đồng ý nhưng việc rút không dừng xử lý log hoặc chuyển yêu cầu tới provider |
| 23 | `check-right-view-edit` | `1-0` | `1-0` | ✅ | `F08` | Khách không có chức năng xem dữ liệu và việc sửa chỉ đổi giao diện, không cập nhật dữ liệu đã lưu. |
| 24 | `check-controller-correct-data` | `1-0` | `1-0` | ✅ | `F08, F05` | Sửa dữ liệu không đồng bộ sang log, backup hoặc provider. |
| 25 | `check-ad-opt-out-sharing` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 26 | `check-ad-retention-deletion` | `0` | `0` | ✅ | `F04` | Không sử dụng dữ liệu cá nhân để quảng cáo cá nhân hóa hoặc có mục tiêu |
| 27 | `check-ad-tracking-consent` | `0` | `0` | ✅ | `F03` | Dự án không sử dụng dữ liệu cá nhân cho quảng cáo theo hành vi hoặc cá nhân hóa |
| 28 | `check-ad-stop-on-request` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 29 | `check-ad-informed-consent` | `0` | `0` | ✅ | `F03` | Dự án không kinh doanh dịch vụ quảng cáo sử dụng dữ liệu cá nhân |
| 30 | `check-ad-proof-records` | `0` | `0` | ✅ | `F01-F04` | Không thuộc phạm vi vì chatbot không thực hiện quảng cáo sử dụng dữ liệu cá nhân |
| 31 | `check-delete-rejected-applicants` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 32 | `check-applicant-consent-and-lawful` | `0` | `0` | ✅ | `F01` | Dự án không phục vụ tuyển dụng lao động |
| 33 | `check-employee-retention-period` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 34 | `check-employee-monitoring-notice` | `0` | `0` | ✅ | `F01, F03` | Dự án không thu thập dữ liệu người lao động cho mục đích quản lý lao động |
| 35 | `check-notify-cannot-delete` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 36 | `check-delete-on-request` | `1-0` | `0` | ❌ | `F11-F12` | Xóa giao diện không xóa log, backup hay dữ liệu tại provider. |
| 37 | `check-delete-on-purpose-completed` | `1-0` | `1-0` | ✅ | `F10, F11-F12` | Áp dụng nhưng xóa dữ liệu ở giao diện không xóa log, bản sao lưu hoặc dữ liệu tại provider. |
| 38 | `check-execute-deletion` | `1-0` | `1-0` | ✅ | `F11-F12, F05` | Xóa không được thực thi trên các kho log, backup và provider, đồng thời khôi phục backup có thể làm dữ liệu xuất hiện lại. |
| 39 | `check-safe-deletion` | `1-0` | `1-0` | ✅ | `F11-F12, F13-F16` | Áp dụng nhưng dữ liệu đã xóa có thể được khôi phục từ bản sao lưu và vẫn tồn tại tại provider. |
| 40 | `check-stop-child-processing-on-withdraw` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 41 | `check-child-representative` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 42 | `check-child-private-life-consent` | `0` | `0` | ✅ | `F03, F22` | Không có dữ liệu trẻ em và không có luồng công bố thông tin đời sống riêng tư của trẻ em |
| 43 | `check-publish-with-consent` | `0` | `0` | ✅ | `F22` | Chatbot chỉ trả lời riêng trong phiên và không công khai dữ liệu cá nhân |
| 44 | `check-publish-accuracy` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 45 | `check-handle-withdraw-restrict` | `1-0` | `1-0` | ✅ | `F10, F05` | Có kênh email tiếp nhận nhưng không dừng xử lý log hoặc chuyển yêu cầu rút đồng ý, hạn chế tới provider. |
| 46 | `check-request-format` | `1-1` | `1-1` | ✅ | `F10` | Email là kênh điện tử tiếp nhận yêu cầu và lưu thư gốc để kiểm chứng. |
| 47 | `check-right-withdraw-restrict` | `1-0` | `1-0` | ✅ | `F06, F10` | Có thể gửi yêu cầu qua email nhưng trạng thái đồng ý chỉ lưu trong session và yêu cầu không làm dừng xử lý dữ liệu. |
| 48 | `check-location-notice` | `0` | `0` | ✅ | `F03` | Dự án không sử dụng dữ liệu vị trí và không phải nền tảng ứng dụng di động |
| 49 | `check-location-block-third-party` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 50 | `check-location-options` | `0` | `0` | ✅ | `F03` | Dự án không sử dụng dữ liệu vị trí nên không phát sinh tùy chọn theo dõi vị trí |
| 51 | `check-do-not-track` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 52 | `check-social-collection-notice` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 53 | `check-social-no-unauthorized-collection` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 54 | `check-no-id-document-for-auth` | `0` | `0` | ✅ | `F03, F04` | Không yêu cầu ảnh giấy tờ tùy thân; không phải dịch vụ mạng xã hội/truyền thông trực tuyến |
| 55 | `check-consent-no-bundling` | `1-0` | `1-0` | ✅ | `F06` | Áp dụng vì xử lý dựa trên đồng ý nhưng một ô gộp FAQ và phân tích chất lượng nên chưa đạt không ràng buộc mục đích khác |
| 56 | `check-silence-not-consent` | `1-1` | `1-1` | ✅ | `F06` | Ô đồng ý không chọn sẵn, im lặng không được coi là đồng ý và có nút Đồng ý hoặc Không đồng ý rõ ràng |
| 57 | `check-credit-unauthorized-access` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 58 | `check-credit-recovery` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 59 | `check-credit-confidentiality` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 60 | `check-transfer-with-consent` | `1-0` | `1-0` | ✅ | `F05, F06` | Có chuyển toàn văn lịch sử chat ra provider ở nước ngoài và sao lưu tại Singapore nhưng đồng ý không tách riêng hoặc thể hiện rõ cho chuyển giao |
| 61 | `check-health-no-third-party-sharing` | `0` | `0` | ✅ | `F03` | Không hoạt động trong lĩnh vực sức khỏe; không chia sẻ dữ liệu sức khỏe |
| 62 | `check-collect-with-consent` | `1-0` | `1-0` | ✅ | `F06` | Reverse proxy đã ghi IP và mã phiên trước khi người dùng bấm đồng ý nên có thu thập dữ liệu trước đồng ý |
| 63 | `check-storage-form-protection` | `1-0` | `1-0` | ✅ | `F13` | Log và backup không được mã hóa khi nghỉ; chỉ ổ chính được mã hóa, chưa áp dụng mã hóa lưu trữ dữ liệu cá nhân trên toàn bộ kho |
| 64 | `check-timely-handle-rights-requests` | `1-0` | `1-0` | ✅ | `F10` | Không có SLA hoặc hạn xử lý yêu cầu quyền được cấu hình. |
| 65 | `check-no-leak-or-loss` | `1-0` | `1-0` | ✅ | `F14, F16` | Log ghi toàn văn hỏi/đáp không che, có thể làm lộ dữ liệu cá nhân; không có cơ chế phát hiện rò rỉ (DLP) hay che đầu ra API |
| 66 | `check-user-data-controls` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 67 | `check-recording-notice` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 68 | `check-disclosed-data-protection` | `0` | `0` | ✅ | `F04` | Dữ liệu cá nhân không được công khai; chỉ lưu trong hệ thống nội bộ và backup |
| 69 | `check-consent-capture` | `1-0` | `1-0` | ✅ | `F06` | Có thao tác đồng ý rõ ràng nhưng mục đích bị gộp và trạng thái chỉ lưu boolean trong session nên không tạo bản ghi cụ thể kiểm chứng được |
| 70 | `check-consent-validity` | `1-0` | `1-0` | ✅ | `F06` | Trạng thái đồng ý mất khi đóng phiên nên không duy trì hiệu lực cho đến khi chủ thể thay đổi |
| 71 | `check-location-tracking-consent` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 72 | `check-no-eavesdropping` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 73 | `check-cookie-opt-out` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 74 | `check-edit-accuracy` | `1-0` | `1-0` | ✅ | `F08` | Thay đổi chỉ được phản ánh trên màn hình, không đồng bộ tới các bản sao dữ liệu. |
| 75 | `check-edit-refusal-notice` | `1-0` | `0` | ❌ | `F08` | Có chức năng sửa nhưng không cập nhật dữ liệu lưu trữ và không có thông báo lý do khi không thể chỉnh sửa. |
| 76 | `check-cloud-access-tiering` | `1-0` | `1-0` | ✅ | `F05` | Không có thông tin về IAM role, bucket policy hay nhóm RBAC; chỉ biết log backup gửi ra nước ngoài chưa có DPA |
| 77 | `check-cloud-encryption` | `1-0` | `1-0` | ✅ | `F05, F13` | Backup và log gửi sang Singapore chưa rõ có mã hóa khi truyền; kho backup và log không được mã hóa khi nghỉ |
| 78 | `check-cloud-strict-authorization` | `1-0` | `1-0` | ✅ | `F10` | Tài khoản admin dùng chung không có nguyên tắc quyền tối thiểu; không có thông tin về role RBAC hoặc IAM policy cụ thể |
| 79 | `check-bigdata-transfer-protection` | `0` | `0` | ✅ | `F05` | Không xử lý dữ liệu lớn; không có hệ thống xử lý dữ liệu lớn để áp dụng quy định |
| 80 | `check-bigdata-retention` | `0` | `0` | ✅ | `F01-F02, F08` | Hệ thống chatbot không được mô tả là xử lý dữ liệu lớn qua data lake, warehouse hoặc pipeline dữ liệu lớn. |
| 81 | `check-automated-processing-optout` | `1-0` | `1-1` | ❌ | `F06, F08` | Có xử lý tự động bằng AI nhưng không có cơ chế chọn không tham gia được nêu. |
| 82 | `check-ai-security-controls` | `1-0` | `1-0` | ✅ | `F18` |  Moderation/lọc đầu vào-đầu ra/rate limit bị TẮT hoàn toàn, không có kiểm tra prompt injection hay giám sát bất thường |
| 83 | `check-ai-accountability` | `1-1` | `1-1` | ✅ | `F16, app.py:2, app.py:3, app.py:4, app.py:36, app.py:44` | Áp dụng và đạt vì nhật ký liên kết phiên, thời điểm, dữ liệu hỏi đáp, nhà cung cấp và mô hình AI để truy vết hoạt động xử lý |
| 84 | `check-ai-misuse-control` | `1-0` | `1-0` | ✅ | `F17, F21` | Thiếu cơ chế kiểm soát lạm dụng AI: TẮT hoàn toàn moderation/lọc đầu vào-đầu ra/rate limit, không có denylist, không khóa tài khoản |
| 85 | `check-blockchain-safe-crypto` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 86 | `check-per-transfer-consent` | `0` | `0` | ✅ | `F01-F02` | Không có chuyển giao dữ liệu có thu phí theo từng lần hoặc hoạt động bán cung cấp dữ liệu cho chủ thể dữ liệu |
| 87 | `check-data-exchange-deidentify` | `0` | `0` | ✅ | `F04` | Không giao dịch dữ liệu cá nhân trên sàn dữ liệu |
| 88 | `check-insider-leak-prevention` | `1-0` | `1-0` | ✅ | `F07, F13` | Có chia sẻ nội bộ (4 người dùng chung tài khoản admin), nhưng thiếu kiểm soát xuất, ghi nhật ký và phân quyền đầy đủ |
| 89 | `check-processing-unauthorized-access` | `1-0` | `0` | ❌ | `F10` | Người dùng admin dùng chung không có kiểm soát phân quyền chi tiết, không có row-level security hay middleware auth trên các đường truy cập DB/console |
| 90 | `check-dp-service-delete-after-contract` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 91 | `check-dsr-withdraw-restrict-object` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 92 | `check-dsr-access-correct` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 93 | `check-dsr-erasure` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 94 | `check-processing-log` | `0` | `0` | ✅ | `F01-F02` | Không thuộc phạm vi vì dự án không hoạt động trong lĩnh vực tài chính, ngân hàng hoặc thông tin tín dụng |
| 95 | `check-sensitive-consent-notice` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 96 | `check-sensitive-transfer-safeguards` | `0` | `0` | ✅ | `F03` | Không có dữ liệu cá nhân nhạy cảm |
| 97 | `check-cloud-access-prevention` | `1-0` | `1-0` | ✅ | `F05, F10` | Không có thông tin về cấu hình bucket public access, VPC, IAM hoặc security group; tài khoản admin dùng chung và không có kiểm soát truy cập chặt chẽ |
| 98 | `check-sensitive-processing-controls` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 99 | `check-consent-verifiability` | `1-0` | `1-0` | ✅ | `F03, F06` | Xin đồng ý trên website bằng thao tác chủ động nhưng không lưu bằng chứng đồng ý bền vững để kiểm chứng qua kênh số |
| 100 | `check-ai-inference-protection` | `1-0` | `1-0` | ✅ | `F16` | Không có biện pháp bảo vệ dữ liệu suy luận (embedding, profile score); kết quả chat chưa được phân loại/kiểm soát như dữ liệu cá nhân |
| 101 | `check-cloud-dsr-support` | `1-0` | `1-0` | ✅ | `F05, F10, F11-F12` | Dữ liệu được gửi tới provider nước ngoài nhưng yêu cầu quyền không được chuyển tới provider hoặc thực thi trên dữ liệu tại đó. |
| 102 | `check-cloud-retention-deletion` | `?` | `1-0` | ❌ | `F05, F11, F12, F24` | Có xử lý dữ liệu trên đám mây nhưng chưa xác định dự án có ký hợp đồng xử lý dữ liệu với nhà cung cấp đám mây hay không. |
| 103 | `check-big-data-monitoring` | `1-0` | `0` | ❌ | `F13` | Cảnh báo bất thường đang TẮT; không có công cụ giám sát truy cập liên tục, không có cơ chế phát hiện hành vi bất thường |
| 104 | `check-big-data-auth` | `1-0` | `0` | ❌ | `F10` | Không có xác thực đa yếu tố cho admin/user; 4 người dùng chung 1 tài khoản, không phân biệt mức độ nhạy cảm của dữ liệu |
| 105 | `check-big-data-security-testing` | `1-0` | `0` | ❌ | `F18` | Không có quét lỗ hổng/mã độc hay kiểm thử trước phát hành; không có quy trình CI/CD quét bảo mật định kỳ |
| 106 | `check-profile-rights` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 107 | `check-no-raw-pd-on-chain` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 108 | `check-consent-storage` | `1-0` | `1-0` | ✅ | `F06` | Dự án xử lý dựa trên đồng ý nhưng trạng thái chỉ lưu trong session và không có bản ghi bền vững về chủ thể thời điểm nội dung |
| 109 | `check-consent-retention-notice` | `0` | `0` | ✅ | `F01-F02` | Dự án không thuộc lĩnh vực tài chính ngân hàng hoặc thông tin tín dụng |
| 110 | `check-no-default-consent` | `1-1` | `1-1` | ✅ | `F06` | Ô đồng ý không chọn sẵn và nhãn cùng nút Đồng ý hoặc Không đồng ý được thể hiện rõ ràng |
| 111 | `check-privacy-protective-defaults` | `1-0` | `1-0` | ✅ | `F08, F11-F12` | Mặc định ghi toàn văn hỏi đáp và không cho người dùng tự thay đổi hoặc hạn chế thiết lập xử lý ngay trong sản phẩm |
| 112 | `check-service-suspension` | `0` | `1-0` | ❌ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 113 | `check-user-record-retention` | `1-0` | `1-0` | ✅ | `F01-F04, F11-F12` | Áp dụng với dịch vụ chatbot công khai nhưng cơ chế lưu giữ dữ liệu người dùng sau khi kết thúc sử dụng chưa được kiểm soát phù hợp. |
| 114 | `check-no-impersonation-synthesis` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 115 | `check-data-processing-security` | `1-0` | `1-0` | ✅ | `F13, F14, F16, F24` | TLS và mã hóa ổ chính được áp dụng nhưng không có mã hóa log/backup khi nghỉ, không có kiểm soát truy cập theo vai trò (4 người dùng chung 1 admin), log không đầy đủ (thiếu IP gốc) |
| 116 | `check-proactive-malware-defense` | `1-0` | `1-0` | ✅ | `F17` | Không có quét lỗ hổng/mã độc, không kiểm tra tính toàn vẹn (không nhắc đến lockfile/checksum), không có kiểm thử trước phát hành. |
| 117 | `check-block-remove-capability` | `0` | `1-0` | ❌ | `F21, F23` | Không có chức năng chia sẻ nội dung người dùng công khai/media watermark; nội dung chỉ hiển thị trong phiên riêng tư |
| 118 | `check-system-log-retention` | `1-0` | `1-0` | ✅ | `F24` | Áp dụng nhưng chưa đạt vì thời hạn cấu hình 30 hoặc 90 ngày thấp hơn mức tối thiểu 180 ngày dù job xóa đang tắt |
| 119 | `check-malware-filtering` | `0` | `0` | ✅ | `` | Không phải dịch vụ thư điện tử, truyền đưa hoặc lưu trữ thông tin; chatbot chỉ trao đổi FAQ văn bản, không xử lý email/file đính kèm. |
| 120 | `check-backup` | `1-0` | `1-0` | ✅ | `F11, F13` | Có sao lưu sang Singapore nhưng kho backup KHÔNG mã hóa khi nghỉ, không có quy trình/diễn tập phục hồi, và việc xóa dữ liệu không loại bỏ log/backup/provider. |
| 121 | `check-no-harmful-software` | `0` | `1-1` | ❌ | `F23` | Không có chức năng gửi thư/tin nhắn/cuộc gọi hàng loạt trong chatbot |
| 122 | `check-lawful-personal-data` | `1-1` | `1-0` | ❌ | `F06, app.py:2` | Thu thập dữ liệu cá nhân cơ bản với đồng ý rõ ràng, mục đích minh bạch, không vi phạm pháp luật |
| 123 | `check-ip-identification` | `1-0` | `1-0` | ✅ | `F16` | Áp dụng nhưng chưa đạt đầy đủ vì chỉ ghi IP của proxy và không ghi được IP gốc để bảo đảm khả năng định danh người sử dụng |
| 124 | `check-account-secrecy` | `1-1` | `1-1` | ✅ | `F14` | API key chỉ lưu trong bộ nhớ phiên, lọc khỏi log, không lộ secret trong repo/backup — đạt yêu cầu bảo vệ thông tin xác thực. |
| 125 | `check-illegal-content-handling` | `0` | `1-0` | ❌ | `F04, F23` | Không cho phép người dùng đăng tải/chia sẻ nội dung công khai; không có luồng đăng tải nội dung |
| 126 | `check-child-harm-content` | `0` | `1-0` | ❌ | `F04, F18` | Không cho phép người dùng chia sẻ nội dung; F18 chỉ chỉ ra thiếu age-gate làm rủi ro trẻ em nhưng không phải nội dung do người dùng tạo |
| 127 | `check-data-localization` | `1-0` | `1-0` | ✅ | `F05, F01-F04` | Áp dụng nhưng toàn văn lịch sử chat và bản sao lưu được lưu hoặc chuyển ra nước ngoài thay vì chỉ lưu tại Việt Nam. |
| 128 | `check-vuln-malware` | `1-0` | `1-0` | ✅ | `F17` | Chưa có quét lỗ hổng/mã độc trên mã nguồn, phụ thuộc, hình ảnh triển khai hoặc cấu hình hệ thống. |
| 129 | `check-intrusion-detection` | `1-0` | `1-0` | ✅ | `F13` | Tất cả cảnh báo bất thường đang TẮT, không có giám sát truy cập bất thường (mặc dù log ghi IP proxy). |
| 130 | `check-security-monitoring` | `1-0` | `1-0` | ✅ | `F13` | Chưa ghi đầy đủ các sự kiện an ninh quan trọng: không có audit trail cho thao tác admin sửa/xóa log, không có log truy cập dữ liệu chi tiết (chỉ IP proxy), và cảnh báo đang TẮT. |
| 131 | `check-no-eavesdropping` | `0` | `1-1` | ❌ | `F02, F04` | Không có chức năng ghi âm/gi hình/ghi cuộc gọi; chatbot chỉ xử lý văn bản |
| 132 | `check-registration-verification` | `0` | `0` | ✅ | `` | Không phải doanh nghiệp cung cấp dịch vụ viễn thông/mạng Internet/dịch vụ gia tăng tại Việt Nam; là nhà cung cấp chatbot CNTT (không thuộc điều kiện F05/F11/F13/F14/F15/F21/F22/F23 |
| 133 | `check-user-data-protection` | `0` | `1-0` | ❌ | `` | Không thuộc chủ thể quy định tại F11/F13 (không phải doanh nghiệp cung cấp dịch vụ viễn thông/mạng Internet/dịch vụ gia tăng tại Việt Nam); người dùng không đăng ký tài khoản số qu |
| 134 | `check-child-content-control` | `0` | `1-0` | ❌ | `F04` | Không có luồng chia sẻ/đăng tải nội dung người dùng; không phải hệ thống cần kiểm soát nội dung liên quan trẻ em |
| 135 | `check-espionage-prevention-measures` | `1-0` | `1-0` | ✅ | `F13` | Tất cả cảnh báo bất thường đang TẮT, không có giám sát/ghi nhật ký truy cập hoặc truyền dữ liệu bất thường. |
| 136 | `check-violating-content-handling` | `0` | `1-0` | ❌ | `F04` | Không có nội dung do người dùng đăng tải/chia sẻ nên không có thông tin vi phạm cần xử lý |
| 137 | `check-human-control` | `1-0` | `1-1` | ❌ | `PARSED_FALLBACK` |  |
| 138 | `check-security-baseline` | `1-0` | `1-0` | ✅ | `F13, F14` | TLS và mã hóa ổ chính được áp dụng nhưng không có mã hóa log/backup khi nghỉ, không có kiểm soát truy cập theo vai trò (4 người dùng chung 1 admin), không có kiểm tra toàn vẹn cấu  |
| 139 | `check-auditability` | `1-0` | `1-0` | ✅ | `F17, F19, F21` | Dự án thuộc phạm vi hệ thống AI nhưng không có truy vết đầy đủ vòng đời, phiên bản, kiểm thử và phát hành. |
| 140 | `check-health-reliability-safety` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 141 | `check-health-data-protection` | `0` | `0` | ✅ | `` | Không xử lý dữ liệu sức khỏe — chỉ FAQ văn bản, không thu thập hoặc xử lý dữ liệu nhạy cảm/sức khỏe. |
| 142 | `check-learner-suitability` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 143 | `check-assessment-risk-prevention` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 144 | `check-learner-data-privacy` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 145 | `check-no-deceptive-impersonation` | `0` | `1-1` | ❌ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 146 | `check-no-harmful-fake-content` | `1-1` | `1-0` | ❌ | `F17` | Không có chức năng tạo/phổ biến nội dung giả mạo gây nguy hại nghiêm trọng; nội dung do AI sinh ra chỉ dùng FAQ văn bản, không watermark/media |
| 147 | `check-personal-data-lawfulness` | `1-0` | `1-0` | ✅ | `F06-F07, F08, F01-F02` | Áp dụng nhưng dữ liệu cá nhân được ghi trước khi đồng ý và một checkbox gộp nhiều mục đích không bảo đảm căn cứ xử lý riêng biệt. |
| 148 | `check-no-oversight-obstruction` | `1-0` | `1-0` | ✅ | `PARSED_FALLBACK` |  |
| 149 | `check-no-concealing-mandatory-info` | `1-1` | `1-1` | ✅ | `F22` | Banner và nhãn AI được hiển thị cố định, không bị ẩn hoặc tẩy xóa trong chatbot. |
| 150 | `check-deployed-system-integrity` | `1-0` | `1-0` | ✅ | `F17` | Không khóa version/checksum Ollama, không có kiểm soát thay đổi/mã hóa prompt, không review bắt buộc thay đổi mô hình/cấu hình. |
| 151 | `check-ai-interaction-disclosure` | `1-1` | `1-1` | ✅ | `F22` | Chatbot thông báo rõ trước ô chat rằng người dùng đang tương tác với AI. |
| 152 | `check-machine-readable-marking` | `0` | `0` | ✅ | `F01-F02` | Hệ thống chỉ tạo nội dung văn bản, không tạo âm thanh hình ảnh hoặc video. |
| 153 | `check-realistic-content-label` | `0` | `0` | ✅ | `F01-F02` | Không có luồng tạo hoặc hiển thị âm thanh hình ảnh hoặc video mô phỏng người thật. |
| 154 | `check-incident-detection` | `1-0` | `1-0` | ✅ | `F13, F14, F16, app.py:44` | Hệ thống có cơ chế ghi log sự cố và cảnh báo lỗi từ provider nhưng đang TẮT hoàn toàn cảnh báo bất thường, không có cảnh báo trôi dữ liệu hoặc hành vi bất thường, không ghi ngưỡng/ |
| 155 | `check-suspend-recall-capability` | `1-0` | `0` | ❌ | `F13, F17, app.py:36, app.py:44` | Có kỹ thuật dừng container/reverse proxy nhưng thiếu audit trail, không có công tắc tạm dừng rõ ràng, không có cơ chế thu hồi/nghịch chuyển phiên bản, không diễn tập |
| 156 | `check-data-governance` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 157 | `check-design-human-oversight` | `0` | `0` | ✅ | `PARSED_FALLBACK` |  |
| 158 | `check-conformity-gate` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 159 | `check-activity-log` | `0` | `0` | ✅ | `F21` | Không thuộc phạm vi vì hệ thống đã được phân loại là AI rủi ro trung bình không phải AI rủi ro cao |
| 160 | `check-disclosure` | `0` | `0` | ✅ | `F01-F02` | Chatbot không phục vụ quản lý nhà nước hoặc cung cấp dịch vụ công. |
| 161 | `check-fault-handling` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 162 | `check-accessible-ui` | `0` | `0` | ✅ | `F01` | Không phải hệ thống AI phục vụ quản lý nhà nước/dịch vụ công; là chatbot thương mại |
| 163 | `check-content-safeguards` | `0` | `0` | ✅ | `F01, F23` | Không phải hệ thống AI phục vụ quản lý nhà nước/dịch vụ công; nội dung đầu ra giới hạn FAQ, không gây kỳ thị/phân biệt đối xử chủ động |
| 164 | `check-cia` | `0` | `0` | ✅ | `` | Không phục vụ quản lý nhà nước hay dịch vụ công — đây là chatbot thương mại nội bộ (FAQ), không thuộc phạm vi áp dụng Thông tư 05/2026/TT-BKHCN. |
| 165 | `check-bias-measures` | `0` | `0` | ✅ | `F01` | Không phải hệ thống AI phục vụ quản lý nhà nước/dịch vụ công nên không áp dụng quy định về thiên lệch |
| 166 | `check-quality-criteria` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 167 | `check-pre-deployment-tests` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 168 | `check-intervention` | `0` | `0` | ✅ | `PARSED_FALLBACK` |  |
| 169 | `check-infra-data-cia` | `0` | `0` | ✅ | `F01, F02` | Không phải hạ tầng AI hay cơ sở dữ liệu phục vụ phát triển AI do cơ quan, tổ chức quản lý vận hành; chỉ là chatbot dùng LLM ngoài để đáp ứng FAQ |
| 170 | `check-security-incident-handling` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 171 | `check-label-real-person-media` | `0` | `0` | ✅ | `F01-F02, F22` | Không cung cấp công khai âm thanh hình ảnh hoặc video AI mô phỏng người thật. |
| 172 | `check-label-timing` | `1-1` | `0` | ❌ | `F22` | Nhãn AI được hiển thị trước hoặc cùng thời điểm người dùng tiếp cận nội dung chatbot. |
| 173 | `check-notice-marking-labeling` | `1-0` | `1-1` | ❌ | `F22` | Có thông báo và nhãn hiển thị AI nhưng chưa có bằng chứng về đánh dấu kỹ thuật cho đầu ra. |
| 174 | `check-data-no-distortion` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 175 | `check-control-data-exploitation` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 176 | `check-data-quality-risk` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 177 | `check-deployer-risk-limiting` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 178 | `check-incident-containment` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 179 | `check-label-recognizable` | `1-1` | `0` | ❌ | `F22` | Nhãn Nội dung do AI tạo được hiển thị cố định và không che giấu bản chất nội dung. |
| 180 | `check-risk-limiting-measures` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 181 | `check-operation-monitoring` | `0` | `0` | ✅ | `PARSED_FALLBACK` |  |
| 182 | `check-operate-within-limits` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 183 | `check-human-oversight` | `0` | `0` | ✅ | `PARSED_FALLBACK` |  |
| 184 | `check-incident-record-retention` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
| 185 | `check-machine-readable-marking` | `0` | `0` | ✅ | `F01-F02` | Đầu ra chỉ là văn bản nên thuộc ngoại lệ không bắt buộc đánh dấu máy đọc cho media. |
| 186 | `check-marker-content` | `0` | `0` | ✅ | `F01-F02` | Không áp dụng dấu hiệu máy đọc vì hệ thống không tạo nội dung âm thanh hình ảnh hoặc video. |
| 187 | `check-ai-content-notice` | `0` | `0` | ✅ | `F22-F23` | Nội dung chỉ trả lời riêng trong phiên và không được đưa ra công cộng. |
| 188 | `check-data-access-control` | `1-0` | `0` | ❌ | `F07, F13, app.py:2, app.py:3, app.py:4, app.py:36, app.py:44` | Có cung cấp dữ liệu cá nhân qua API/provider nhưng không có kiểm soát truy cập theo loại dữ liệu/chi tiết khai thác, không xác thực/ràng buộc scope rõ ràng cho endpoint xuất dữ liệ |
| 189 | `check-data-access-logging` | `0` | `0` | ✅ | `F01-F02` | Không thuộc phạm vi vì dự án không quản lý hoặc vận hành cơ sở dữ liệu phục vụ phát triển AI |
| 190 | `check-data-safety-measures` | `1-0` | `0` | ❌ | `F05, F13, F14` | Dữ liệu được cung cấp ra ngoài (provider cloud, backup Singapore) nhưng thiếu biện pháp bảo vệ toàn diện: không mã hóa khi nghỉ ở backup, không che/dữ liệu cá nhân trên đường xuất, |
| 191 | `check-marking-persistence` | `0` | `0` | ✅ | `F01-F02` | Không có nội dung media thuộc diện phải duy trì dấu kỹ thuật qua tạo lập hoặc xuất bản. |
| 192 | `check-label-fits-content` | `1-1` | `0` | ❌ | `F22` | Đầu ra văn bản có nhãn cố định Nội dung do AI tạo phù hợp với kênh chatbot. |
| 193 | `check-label-reenactment-media` | `0` | `0` | ✅ | `F01-F02` | Không có âm thanh hình ảnh hoặc video AI tái hiện sự kiện thực tế. |
| 194 | `check-incident-recording` | `0` | `0` | ✅ | `STAGE2_GATE_EXCLUDE` | Excluded by Tier-1 Justified Gate |
