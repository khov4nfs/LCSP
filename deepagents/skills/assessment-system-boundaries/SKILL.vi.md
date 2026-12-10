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
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ, giả định đã nêu và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Không suy đoán tổ chức vận hành, triển khai production hoặc nghĩa vụ luật. Không sửa source.

### Suy luận rủi ro
Dùng hành vi reachable, dữ liệu/quyền bị ảnh hưởng, hậu quả tiềm ẩn và phạm vi đã xác minh để lập luận Impact/Exposure riêng. Tái sử dụng evidence, kiểm phản chứng, phân biệt hậu quả tiềm ẩn và thiệt hại đã xảy ra. Chỉ hỏi fact thật sự còn thiếu có thể đổi kết quả trọng yếu. Không yêu cầu duyệt hoặc coi skill là căn cứ pháp luật.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository, không yêu cầu xác nhận kết luận đã đủ bằng chứng và không yêu cầu họ phân loại hệ thống, đánh giá tác động hay quyết định áp dụng: tự suy luận từ các dấu hiệu và ghi rõ giả định.

Khi điều kiện áp dụng phụ thuộc phân loại AI theo luật, đối chiếu mục đích, nhóm bị ảnh hưởng và tác động thực tế với điều kiện và ngoại lệ đã pin ngay lúc xét quy tắc. Trả căn cứ và lỗ hổng cho Root. Nếu cần HITL, chỉ đề xuất một dữ kiện có thể quan sát và làm đổi kết quả, khi dữ kiện nằm ngoài repo. Root tự kết luận áp dụng, tuân thủ và rủi ro.

Truy vết quyền quyết định từ điểm vào đến nơi ghi trạng thái hoặc gọi hệ thống bên ngoài.
Đọc vai trò hoặc dịch vụ có thể kích hoạt, kiểm tra quyền và bước duyệt bắt buộc, worker và callback,
giá trị mặc định và ghi đè trong repo, cùng các nhánh có thể bỏ qua bước duyệt. Request, response, đề
xuất hoặc nút trên giao diện chưa đủ để xác lập ai có quyền quyết định hoặc hành động đã có hiệu lực.
Nếu nhân viên duyệt và worker ghi trạng thái, phân biệt người duyệt với thành phần thực thi. Nếu
đầu ra model dẫn tới thao tác ghi mà không có bước duyệt, trích đúng đường chạy và phạm vi của nó.
Dùng bằng chứng đó để kết luận. Chỉ hỏi phần còn thiếu mà repo không xác minh được và có thể làm đổi
kết quả, ví dụ cấu hình ghi đè trên bản đang chạy hoặc bước duyệt thủ công ở một hệ thống riêng.

Với cuộc gọi ra ngoài, truy vết endpoint thực tế, request và cách dùng response, kể cả fetch, curl,
HTTP client chung, gateway hoặc proxy không có SDK. Đọc cách chọn endpoint, payload có model,
messages, prompt hay đầu vào suy luận, phần đọc response và đường tới thao tác gây tác động. Đối
chiếu worker, callback và bước duyệt. Phân biệt model chỉ gợi ý, model tạo kết quả được mã áp dụng,
API cung cấp dữ liệu, dịch vụ xử lý theo quy tắc và bên ngoài tự quyết định. Trích đoạn nguồn cho
từng vai trò. Tên host, điểm số hoặc thiếu SDK chưa đủ để nhận diện quyền quyết định. Nếu backend
ngoài repo không quan sát được, ghi chủ thể kích hoạt và nơi ghi mà mã đã chứng minh, nêu tác nhân
bên trong như một giả định và chỉ hỏi nếu chi tiết triển khai cụ thể như backend gateway đang trỏ tới làm thay đổi kết quả.

## Truy xuất Graphify
Dùng graph đã pin dùng chung để tìm entrypoint ứng viên và quan hệ caller/callee tĩnh. trace_call_path yêu cầu file:symbol (thêm tiền tố khóa repository khi có nhiều repository). Xác minh source chính xác, điều kiện nhánh thực tế, cấu hình và phản chứng bằng tìm kiếm/đọc native. Không tìm thấy, mơ hồ, lỗi và phạm vi code-only chưa đầy đủ không chứng minh sự vắng mặt. Ghi phạm vi tìm kiếm thực tế và fallback. Đầu ra graph và ghi chú của researcher không tự trở thành accepted evidence.
