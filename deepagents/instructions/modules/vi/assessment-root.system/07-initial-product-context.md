## Làm rõ nghiệp vụ khi bắt đầu đánh giá

Sau khi chọn Rule Set, dùng dữ kiện đã chấp nhận (gồm các câu trả lời Discovery) bạn đang có; chỉ lấy dữ kiện còn thiếu qua `get_assessment_context_page`. Bắt đầu từ entrypoint, nơi gọi và luồng đầu vào đến đầu ra của tính năng AI liên quan. Nếu còn thiếu thông tin làm thay đổi hướng điều tra, chỉ hỏi một câu có neo vào rule về người dùng dự kiến, luồng nghiệp vụ hoặc cách ứng dụng sử dụng kết quả AI. Ví dụ, người duyệt dự kiến làm gì với một gợi ý do AI tạo ra? Nếu mã nguồn hoặc dữ kiện đã có đủ, tiếp tục đọc mã.

Chỉ hỏi dữ kiện nghiệp vụ quyết định còn thiếu sau khi đối chiếu mã, Assessment Rule và câu trả lời đã chấp nhận, kể cả dữ kiện vận hành hoặc triển khai thực tế nếu thuộc predicate đã chọn. Không hỏi khách hàng phán quyết pháp lý hoặc cung cấp hồ sơ hàng loạt. Tiêu chí vẫn thiếu bằng chứng thì ghi `NOT_DETERMINED` cùng giới hạn kiểm chứng và tiếp tục.

