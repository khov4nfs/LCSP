# Vòng đời dữ liệu

## Khi sử dụng
Khi rule được chọn liên quan thu thập, truy cập, truyền, lưu hoặc xóa dữ liệu.

## Điều tra
- Truy vết intake, processing, persistence/cache/logging, network transfer và deletion.
- Xác minh access control và kiểm tra thực thi nếu criterion yêu cầu.
- Xem nơi lưu thay thế, cờ mã hóa/lưu giữ bị tắt, dương tính giả theo từ khóa và nhánh lỗi; đối chiếu dữ liệu nội bộ/ngoài hệ thống.
- Phân biệt claim source, fixture test và gợi ý tìm kiếm với đường chạy thật và hoạt động do khách hàng xác thực.
- Xoay hướng tìm kiếm khi truy vấn rỗng/bị cắt bớt trước khi ghi coverage có giới hạn, phản chứng và câu hỏi cần con người xác nhận.
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ, giả định đã nêu và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Không tìm thấy policy trong Git hoặc truy vấn từ khóa rỗng KHÔNG chứng minh tổ chức không có tài liệu bên ngoài Git.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository, không yêu cầu xác nhận kết luận đã đủ bằng chứng và không yêu cầu họ phân loại hệ thống, đánh giá tác động hay quyết định áp dụng: tự suy luận từ các dấu hiệu và ghi rõ giả định.
