# Báo cáo kiểm tra cache và chi phí token Assessment

Ngày: 2026-12-03. Workspace: `LCSP-worktree`. Mục tiêu: kiểm chứng cache trên route đang dùng trước khi tiếp tục assessment dài. Không lưu khóa, URL có credentials, source repository hoặc nội dung khách hàng.

## 1. Phép thử cache thực tế — DONE

Gửi tuần tự hai request trực tiếp tới Anthropic-compatible proxy đang cấu hình trong `.env` của worktree, model `claude-sonnet-4-6`. System prefix tổng hợp dài 28.432 ký tự được giữ nguyên, có `cache_control: {type: ephemeral}` (TTL mặc định). User message chỉ thay số lượt thử. Mỗi request đặt `max_tokens=16`, không bật retry. Nội dung là các dòng tham chiếu synthetic, không có dữ liệu dự án.

SHA-256 prefix: `7969732e3ecebbafbc0588cccab3873760d97fb8f59bd51e762b4aaad2f1f8a9`.

| Request | HTTP | Input do proxy báo | Output | Cache write | Cache read | Thời gian |
| ------- | ---: | -----------------: | -----: | ----------: | ---------: | --------: |
| 1       |  200 |             22.578 |      5 |           0 |          0 | 3,29 giây |
| 2       |  200 |             22.578 |      5 |           0 |          0 | 5,32 giây |

Cả hai usage response có `cache_creation_input_tokens=0`, `cache_read_input_tokens=0`, `ephemeral_5m_input_tokens=0`, `ephemeral_1h_input_tokens=0`; stop reason `end_turn`. Proxy nhận request nhưng **không có cache hit/write được báo trong phép thử này**, kể cả khi chỉ định cache rõ ràng. Chưa đủ bằng chứng kết luận proxy luôn không hỗ trợ cache: có thể proxy bỏ cấu hình, không trả counters, thay backend hoặc có chính sách cache riêng. Cần xác nhận từ đơn vị proxy.

Tổng usage do proxy báo: 45.156 input, 10 output tokens. Nếu áp tariff local đã dùng ở lượt trước (input 104.940.000.000 và output 524.700.000.000 microcredits/triệu token), chi phí danh nghĩa tương đương **4.744.918.440 microcredits = 4.744,918440 credits**. Đây là phép quy đổi để ước lượng, không phải hóa đơn proxy; phép thử gọi trực tiếp không tạo admission, usage receipt hoặc debit trong LCSP. Cần đối chiếu usage trên dashboard proxy vì đây là thông số do proxy tự báo.

## 2. Kiểm tra prefix và payload — DONE ở phạm vi source/tests

- Không tìm thấy cấu hình `cache_control` trong route/middleware hiện tại bằng tìm kiếm tập trung. Việc chỉ bổ sung cache marker chưa chứng minh hữu ích vì phép thử trực tiếp cũng trả counters bằng 0.
- `deepagents/middleware/approved_instructions.py`, phương thức `_prepare`: system text lấy từ instruction bundle; runtime metadata được thêm ở cuối messages. Đây là cấu trúc thuận lợi cho prefix ổn định, nhưng chưa có capture hai request production liên tiếp để chứng minh prefix thực tế giống nhau hoàn toàn. Tool list vẫn cần được so sánh theo request thực tế trước khi tuyên bố cache-ready.
- `deepagents/assessment_root/tools.py`: context overview trả summary/page pointers; coverage mặc định 10, tối đa 25 mục; context collections mặc định 5, tối đa 10 mục; context detail, rule detail và rule catalog có giới hạn 4.096 bytes. Không có căn cứ để thêm một cơ chế phân trang trùng lặp chỉ nhằm tiết kiệm token.
- Chạy `test_assessment_context_paging.py`, `test_runtime_instruction_bundle.py`, `test_working_context_policy.py`: **106/106 PASS**, một warning deprecation pytest từ dependency.

## 3. Context compaction — ĐÃ ÁP DỤNG, CHƯA ĐO TIẾT KIỆM

Root đang dùng trigger thử nghiệm `min(100.000 token, 80% cửa sổ input nếu nhỏ hơn)`; worker đã build/restart và kiểm tra trực tiếp trong container ở lượt trước. Trigger cũ tương đương khoảng 800.000 với route 1 triệu token. Không sửa thêm ngưỡng sau phép thử cache này. Trigger là thời điểm bắt đầu tóm tắt, không đảm bảo mọi request nhỏ hơn ngưỡng vì system prompt, tool schema, các messages được giữ và dữ kiện bắt buộc vẫn chiếm token.

## 4. Assessment so sánh đầy đủ — CHƯA THỰC HIỆN

Không tiếp tục assessment dài trong đợt này sau khi hai request nhỏ đều tính toàn bộ input và không ghi nhận cache. Quota provider từng gây 402 ở lượt trước; hai response 200 hiện tại chỉ chứng minh các request thử đã được chấp nhận, không chứng minh đủ quota cho cả assessment. Chưa có số liệu chứng minh trigger 100.000 giảm tổng tiền.

Thứ tự tiếp theo:

1. Xác nhận proxy có hỗ trợ Anthropic prompt caching cho alias này, có chuyển tiếp `cache_control`, có trả cache counters và mức giá cache thực tế. Nếu không hỗ trợ, dùng route có cache được xác minh hoặc tiếp tục theo phương án không cache với payload nhỏ và compaction.
2. Nếu hỗ trợ, kiểm tra payload qua adapter thật bằng mock transport, sau đó chỉ lặp lại phép thử nhỏ; cần thấy write/read counters trước khi rollout cấu hình cache.
3. Chạy assessment nhỏ ở SHADOW với ít rule, theo dõi input/cache/output và token summarization từng call; đối soát các admission unknown liên quan trước khi resume ví đang bị chặn.
4. Chỉ chốt ngưỡng hoặc thay đổi thêm tool payload khi so sánh tổng charge và chất lượng đầu ra trên cùng kịch bản. Không tính số tiền tiết kiệm giả định thành kết quả thực đo.

## Tài liệu tham chiếu

- [Biên lai assessment trước](assessment-local-billing-smoke-report-2026-12-03.md).
- [Anthropic prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching): prefix cache gồm tools, system và messages; marker phải được provider hỗ trợ và counters usage cần được kiểm tra.
