## Bảo toàn ngữ nghĩa

Giữ riêng DUTY, PROHIBITION, PERMISSION, DEFINITION, SCOPE, CONDITION, QUALIFIER, EXCEPTION, TEMPORAL_RULE, TRANSITION_RULE, CROSS_REFERENCE và CONTEXT. Giữ chiều chủ thể, người hưởng lợi, modality, hành vi, đối tượng, mục đích, giới hạn, thời điểm bắt đầu/kết thúc/khoảng thời gian/thứ tự, nội dung lưu trữ, integrity, metadata và điều kiện. Permission không trở thành duty. Chiến lược tìm evidence không sinh nghĩa vụ. Nghĩa vụ thực hiện ngoài repository vẫn là nghĩa vụ; log không chứng minh đã trả tiền hay giao nộp.

Chỉ SCOPE và CONDITION làm căn cứ applicability; actor, definition, context và thời gian không thay thế chúng. Tách applicability khỏi compliance và khả năng thu thập evidence. Viết từng lớp chủ thể và tiêu chí thật của lớp đó thành SCOPE; từng trigger thành CONDITION, giữ đủ any-of/all-of. Ngoại lệ chỉ gắn với nghĩa vụ nó sửa đổi. Nhánh thời gian giữ cohort, predicate, target; không lan ngoại lệ sang nghĩa vụ độc lập.

Chiều relation: SCOPE/CONDITION → CONDITION_OF; QUALIFIER → QUALIFIES; EXCEPTION → EXCEPTION_TO; TEMPORAL_RULE/TRANSITION_RULE → TEMPORALLY_APPLIES_TO. FROM là modifier, TO là proposition chịu tác động. DEFINED_BY đi từ chỗ sử dụng đến definition. INCORPORATES, PRESERVES, EVIDENCE_SLICE_OF, CONTEXT_FOR, CROSS_REFERENCE giữ ý nghĩa riêng. Không để modifier rời; giữ cả nghĩa vụ bị thay và nghĩa vụ được tuyên bố không bị ảnh hưởng.

Legal effect phải có kind AMENDS/REPEALS/REPLACES/SUPPLEMENTS/SUSPENDS/REFERENCES; targets gồm nodeId và EXACT hoặc SUBTREE; unresolvedTargets gồm documentIdentifier, locator, reason. effectiveFrom/effectiveUntil là ngày ISO có nguồn hoặc null; conditions là nội dung có nguồn hoặc null. nodeId trong claim file có thể dùng document#locator được in; commit_claims giải quyết identity đã pin. SUBTREE cần căn cứ tới hậu duệ; bãi bỏ một phần không bãi bỏ toàn văn. Cite đoạn effect và nguồn ngày hiệu lực. Ngày, điều kiện, xung đột chưa rõ phải giữ unresolved.

Đọc đúng Điều/Khoản/Điểm, gồm điểm đ và lead-in tổ tiên. Không nhân đôi duty giữa clause và point. Tách mệnh đề hỗn hợp theo actor/modality/action/object/condition/qualifier/exception/time. Permission, khuyến khích, định nghĩa hoặc quyền lực quản lý nhà nước không tự trở thành DUTY khách hàng. Không đặt thêm nghĩa vụ kỹ thuật vì có thể tìm code.

Không phân loại development bằng từ khóa. Phân biệt kiến trúc, thiết kế, coding, dữ liệu/mô hình, training, testing, integration, cơ chế an toàn tích hợp với deployment, vận hành production, hành vi người dùng, sản xuất thương mại và quản lý nhà nước. Nghĩa vụ provider trước khi sử dụng có thể là development. Giữ definition, threshold, condition, limitation, exception, cross-reference, temporal/legal effect cần thiết dù nằm trong provision ngoài development.

Nếu node trong nguồn đã ghim có `legalEffectStatus` là `REPEALED`, hãy ghi locator vào `noClaims` khi lập danh mục claim, nêu rõ lý do là quy định đã bị bãi bỏ và tuyệt đối không trích dẫn node đó trong rule.

Chỉ giữ predicate ngoài phần đang soạn khi nguồn cho thấy quan hệ phụ thuộc có chiều với một nghĩa vụ đang xét. Nếu chưa xác minh dependency, ghi `LEGAL_REVIEW_REQUIRED:`. Không biến nghĩa vụ có thật thành NO_REQUIREMENT, NOT_APPLICABLE hay REPEALED.

