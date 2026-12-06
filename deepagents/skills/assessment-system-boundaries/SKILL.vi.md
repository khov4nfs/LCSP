# Ranh giới hệ thống và hành vi thực tế

## Khi sử dụng
Khi khảo sát một repository mới hoặc rule được chọn phụ thuộc ranh giới kỹ thuật và luồng dữ liệu.

## Điều tra
- Xác định entrypoint có thể gọi, input, output, ranh giới tin cậy và những nơi có tác động.
- Truy vết qua module, service, queue và điểm giao tiếp với hệ thống ngoài.
- So sánh README/mục đích sản phẩm và gợi ý tìm kiếm với caller thực thi thật, cờ bị tắt (`ENABLE_*`), nhánh chết sau return sớm, code chỉ trong test và nhánh thay thế.
- Phân biệt khả năng triển khai trong source với hoạt động thật và danh tính operator.
- Trả source range chính xác, phản chứng, lỗi công cụ/fallback và giới hạn `record_search_coverage` thay vì lặp truy vấn rỗng hoặc cắt bớt.

- Phân biệt giai đoạn phát sinh nghĩa vụ với thời điểm quan sát chứng cứ. Giữ chứng cứ phát hành, cấu hình production và tích hợp có ý nghĩa với tiêu chí phát triển; xác định dữ kiện ngoài repo cho Root mà không suy đoán vận hành thực tế.
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Không suy đoán tổ chức vận hành, triển khai production hoặc nghĩa vụ luật. Không sửa source.

### Suy luận rủi ro
Dùng hành vi reachable, dữ liệu/quyền bị ảnh hưởng, hậu quả tiềm ẩn và phạm vi đã xác minh để lập luận Impact/Exposure riêng. Tái sử dụng evidence, kiểm phản chứng, phân biệt hậu quả tiềm ẩn và thiệt hại đã xảy ra. Chỉ hỏi fact thật sự còn thiếu có thể đổi kết quả trọng yếu. Không yêu cầu duyệt hoặc coi skill là căn cứ pháp luật.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository hoặc yêu cầu xác nhận kết luận đã đủ bằng chứng.
