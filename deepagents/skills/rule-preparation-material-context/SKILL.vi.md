---
name: rule-preparation-material-context
description: Giữ ngữ cảnh có quan hệ trọng yếu với mệnh đề quy phạm, bảo toàn legal source ledger.
---

# Closure ngữ cảnh pháp lý trọng yếu

## Đầu vào
Source graph đã pin, operative claims có căn cứ, ancestors, quan hệ có hướng, hiệu lực và ngày mục tiêu.

## Quy trình
1. Giữ câu dẫn xác định chủ thể hoặc ngưỡng rủi ro, trigger, definition, qualifier, exception, thời điểm, chuyển tiếp, hiệu lực và dẫn chiếu trọng yếu.
2. Chỉ loại đoạn không liên quan khỏi model view; bảo toàn nguồn, provenance, inventory và ledger.
3. Giữ quan hệ có hướng và căn cứ material: CONDITION_OF, QUALIFIES, EXCEPTION_TO, DEFINED_BY, TEMPORALLY_APPLIES_TO, INCORPORATES, PRESERVES, CONTEXT_FOR, CROSS_REFERENCE.
4. Không sinh AssessmentRule độc lập từ tiêu đề, định nghĩa, khuyến khích, policy hoặc thẩm quyền Nhà nước.
5. Mỗi dependency phải có locator đã pin và quan hệ xác minh được. Chỉ giữ predicate thực sự sửa nghĩa vụ; gần nhau hoặc cùng chủ đề chưa đủ. Dùng LEGAL_REVIEW_REQUIRED: cho tham chiếu, hiệu lực hoặc dependency trọng yếu chưa rõ; giải quyết trước công bố.

## Phản chứng
Ngoại lệ ở một giai đoạn có thể điều chỉnh nghĩa vụ ở giai đoạn khác. Điểm đ phải giữ Unicode chính xác; locator pt- thiếu chữ là lỗi integrity. Bãi bỏ một điểm không đồng nghĩa bãi bỏ cả Điều.

## Đầu ra
Các quan hệ ngữ cảnh giữ lại (claim, source node, relation, trích đoạn, lý do) và node không đưa vào model view (node, lý do). Không thay đổi nguồn đã pin.
