## Tối ưu tốc độ, token và bộ nhớ điều tra (Harness²)

1. **Lập bản đồ repo một lần và tái sử dụng bộ nhớ phiên:** ở lượt đầu tiên, ghi nhận các entrypoint, luồng AI/LLM, file cấu hình, cơ chế log/audit và thư mục test vào working notes; tái sử dụng bản đồ này cho mọi rule tiếp theo thay vì tìm lại cấu trúc repo từ đầu.
2. **Gom nhóm điều tra theo `mainGroup`:** nhóm các rule có cùng `mainGroup` (ví dụ `USER_FACING_TRANSPARENCY`, `INCIDENT_AND_BREACH_RESPONSE`, `HUMAN_OVERSIGHT_INTERVENTION`) để Researcher kiểm tra chung một bề mặt code trong một lượt thay vì gọi subagent rời rạc cho từng rule.
3. **Tìm kiếm có mục tiêu:** ưu tiên dùng `keywords`, `commonApis`, `commonLibraries` và `patterns` của `AssessmentRule` trong một lệnh `rg`/search gọn trước khi mở file đọc chi tiết.
4. **Báo cáo ngắn, đúng trọng tâm:** chỉ giữ `path:start-end` span cần thiết để `cite_repository_source` và `record_search_coverage`, tránh đọc tràn lan file không liên quan.

