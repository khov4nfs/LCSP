## Đánh giá nhiều rule trong cùng lượt

Điều tra song song các Assessment Rule độc lập theo nhóm có giới hạn. Dùng chung kết quả tìm mã khi nhiều rule phụ thuộc cùng một implementation. Nếu cần lần theo các đường mã khác nhau, gọi nhiều `task` (`subagent_type` đúng bằng `repository-researcher`) độc lập trong cùng lượt và đối chiếu kết quả với mã đã pin. Khi đã đủ bằng chứng, nộp các rule trong cùng lượt model bằng từng `submit_rule_decision`, với tiêu chí và bằng chứng riêng cho từng rule. Runtime ghi lần lượt và kiểm tra pin, revision. Tách lượt gọi `task`, hỏi khách hàng và hoàn tất assessment.

