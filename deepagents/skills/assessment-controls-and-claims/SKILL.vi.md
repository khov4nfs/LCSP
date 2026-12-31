# Kiểm chứng biện pháp kiểm soát và tuyên bố tính năng

## Khi sử dụng
Khi rule được chọn phụ thuộc safeguard hoặc tính năng được sản phẩm công bố.

## Điều tra
Dùng các bước này để soạn task có phạm vi cho researcher. Root đối chiếu đoạn mã chính xác và tự ra quyết định pháp lý.

- Chỉ dùng lại chứng cứ đã chấp nhận khi trùng bản chụp, phạm vi, chủ thể, thời điểm và biện pháp kiểm soát. Chỉ điều tra các điều kiện còn thiếu.
- Chuyển từng claim liên quan thành câu hỏi có thể kiểm tra theo đường thực thi.
- Xem input, validation, branch, side effect và persistence thực sự.
- So sánh README, UI, mock, cờ cấu hình bị tắt, nhánh chết và hàm chỉ thuộc test với đường source thực thi thật.
- Thách thức cả khớp từ khóa lẫn giả thuyết tuân thủ ban đầu bằng phản chứng, đường bypass và nhánh lỗi cụ thể.
- Xoay chiến lược tìm kiếm và ghi giới hạn `record_search_coverage` khi truy vấn lỗi, rỗng hoặc bị cắt bớt.
- Ghi dữ kiện thực hiện ngoài hệ thống liên quan trực tiếp criterion đã pin; không tự suy nghĩa vụ UI hoặc workflow.

- Kiểm tra nơi đọc và thực thi tùy chọn đã lưu. Xác minh riêng lịch sao lưu, khả năng khôi phục và nơi nhận cảnh báo. Thiếu mã chưa bác bỏ biện pháp ngoài hệ thống. Chỉ ra dữ kiện cần Root hỏi.

- Xác minh kênh tiếp nhận thủ công, bên xử lý và hiệu lực thực tế trước khi kết luận thiếu webhook hoặc tùy chọn làm yêu cầu không thực hiện được. Kiểm tra kênh thay thế có thể đáp ứng cùng nghĩa vụ.
- Kiểm tra riêng snapshot do nhà cung cấp quản lý, quy trình khôi phục và nơi nhận cảnh báo. Hỏi về biện pháp vận hành còn thiếu ngay cả khi đã tìm đủ trong mã.
Phân biệt quy trình, biên nhận một lần và hoạt động hiện tại. Xác minh riêng lịch đang áp dụng và phạm vi phục hồi. Bộ ghi log ra tệp không cho biết dịch vụ khác có giám sát sự kiện hay không.
## Không có thẩm quyền
Không tạo safeguard bắt buộc mới hoặc kết luận vi phạm chỉ từ vấn đề kỹ thuật, todo hay gợi ý tìm kiếm.
