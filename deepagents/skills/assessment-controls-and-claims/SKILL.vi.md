# Kiểm chứng biện pháp kiểm soát và tuyên bố tính năng

## Khi sử dụng
Khi rule được chọn phụ thuộc safeguard hoặc tính năng được sản phẩm công bố.

## Điều tra
- Chuyển từng claim liên quan thành câu hỏi có thể kiểm tra theo đường thực thi.
- Xem input, validation, branch, side effect và persistence thực sự.
- So sánh README, UI, mock, cờ cấu hình bị tắt, nhánh chết và hàm chỉ thuộc test với đường source thực thi thật.
- Thách thức cả khớp từ khóa lẫn giả thuyết tuân thủ ban đầu bằng phản chứng, đường bypass và nhánh lỗi cụ thể.
- Xoay chiến lược tìm kiếm và ghi giới hạn `record_search_coverage` khi truy vấn lỗi, rỗng hoặc bị cắt bớt.
- Ghi fact cần operator xác minh ngoài source.
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ, giả định đã nêu và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Không tạo safeguard bắt buộc mới hoặc kết luận vi phạm chỉ từ vấn đề kỹ thuật, todo hay gợi ý tìm kiếm.

### Suy luận rủi ro
Dùng hành vi reachable, dữ liệu/quyền bị ảnh hưởng, hậu quả tiềm ẩn và phạm vi đã xác minh để lập luận Impact/Exposure riêng. Tái sử dụng evidence, kiểm phản chứng, phân biệt hậu quả tiềm ẩn và thiệt hại đã xảy ra. Chỉ hỏi fact thật sự còn thiếu có thể đổi kết quả trọng yếu. Không yêu cầu duyệt hoặc coi skill là căn cứ pháp luật.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository, không yêu cầu xác nhận kết luận đã đủ bằng chứng và không yêu cầu họ phân loại hệ thống, đánh giá tác động hay quyết định áp dụng: tự suy luận từ các dấu hiệu và ghi rõ giả định.
