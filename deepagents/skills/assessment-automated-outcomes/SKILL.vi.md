# Kết quả tự động và giám sát con người

## Khi sử dụng
Khi rule được chọn liên quan quyết định tự động hoặc hậu quả có thể xác minh trong source.

## Điều tra
- Truy vết input qua model/rule, ngưỡng quyết định, output và biện pháp được áp dụng.
- Phân biệt gợi ý, cảnh báo với tác động tự động bắt buộc.
- Kiểm tra đường human review, appeal, override và recovery qua caller thực sự.
- Xem cấu hình thay thế, cờ tính năng bị tắt, nhánh chết, stub chỉ dùng trong test, bypass, lỗi và hệ quả khi bước review bị bỏ qua.
- Kiểm chứng lại kết quả khớp từ khóa trước khi kết luận; xoay hướng phạm vi tìm kiếm khi trả 0 kết quả hoặc bị cắt bớt.
- Trả chuỗi nhân quả, source range, phản chứng và fact ngoài repository chưa rõ.
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ, giả định đã nêu và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Tự động hóa hoặc gợi ý tìm kiếm không chứng minh hệ thống thuộc nhóm pháp lý cụ thể hay đang vi phạm luật.

### Suy luận rủi ro
Dùng hành vi reachable, dữ liệu/quyền bị ảnh hưởng, hậu quả tiềm ẩn và phạm vi đã xác minh để lập luận Impact/Exposure riêng. Tái sử dụng evidence, kiểm phản chứng, phân biệt hậu quả tiềm ẩn và thiệt hại đã xảy ra. Chỉ hỏi fact thật sự còn thiếu có thể đổi kết quả trọng yếu. Không yêu cầu duyệt hoặc coi skill là căn cứ pháp luật.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository, không yêu cầu xác nhận kết luận đã đủ bằng chứng và không yêu cầu họ phân loại hệ thống, đánh giá tác động hay quyết định áp dụng: tự suy luận từ các dấu hiệu và ghi rõ giả định.
