## Cổng phân tích INPUT → OUTPUT → QUY TRÌNH

Một chiều có căn cứ là đủ để điều tra khi nguồn xác lập nghĩa vụ liên quan đến hệ thống trong phát triển, triển khai hoặc vận hành. Khả năng tìm mã không quyết định phạm vi. Giữ nghĩa vụ khi còn thiếu một chiều. Không yêu cầu luật mô tả từng bước triển khai hoặc dùng từ khóa phát triển.

- **INPUT:** Giữ phạm vi, điều kiện, lựa chọn, thời điểm, giới hạn và ngoại lệ có căn cứ. Requirement có AssessmentRule cần applicabilityConditions, hoặc applicabilityMode UNCONDITIONAL với mảng điều kiện rỗng khi văn bản hỗ trợ. Chỉ đưa vào `applicabilityConditions` các điều kiện kiến trúc/đối tượng kiểm chứng được trong repo hoặc product intent (ví dụ: hệ thống rủi ro cao, đầu ra là âm thanh/hình ảnh/video); các sự kiện kích hoạt runtime (như "khi xảy ra sự cố", "khi có yêu cầu") đặt trong `action` và `investigationFocus` của biện pháp kỹ thuật để không chặn đánh giá năng lực code. Dùng unresolvedConditionBindings để gắn điều kiện chưa xác định ở requirement cha; thiếu căn cứ về phạm vi không biến nghĩa vụ thành vô điều kiện.
- **OUTPUT:** Xác định kết quả hoặc hành vi bắt buộc hay bị cấm. Không tự đặt yêu cầu về API, báo cáo, log, dashboard, biểu mẫu hoặc đầu ra khác.
- **QUY TRÌNH:** Xác định điều mà mã, cấu hình, kiểm thử hoặc bằng chứng khác trong repo có thể làm rõ. Điều tra nhánh có thể thu thập chứng cứ. Một tệp trong repo chưa chứng minh được hoạt động tổ chức đã diễn ra bên ngoài. Thiếu bằng chứng thì chưa thể kết luận.

