# Ranh giới hệ thống và hành vi thực tế

## Khi sử dụng
Khi khảo sát repository mới hoặc rule cần xác định ranh giới hệ thống thực tế.

## Điều tra
Dùng các bước này để soạn task có phạm vi cho researcher. Root đối chiếu đoạn mã chính xác và tự ra quyết định pháp lý.

- Tìm entrypoint có thể gọi, ranh giới tin cậy, input, output, chủ thể bị tác động và hiệu ứng cuối. Truy caller qua module, service, queue và hệ thống ngoài.
- Đối chiếu README và gợi ý tìm kiếm với caller thực, flag bị tắt, return sớm, code test và đường thay thế. Phân biệt giai đoạn chịu điều chỉnh với thời điểm quan sát chứng cứ: artifact phát hành, cấu hình production và tích hợp có thể hỗ trợ nghĩa vụ hệ thống do luật quy định.
- Với tự động hóa có tác động, truy quyền quyết định qua xác thực/ủy quyền, bước duyệt thực thi bắt buộc hoặc bypass đến nơi ghi trạng thái hay tác động ngoài hệ thống. Phân biệt người duyệt, người quyết định, worker và dịch vụ ngoài.
- Với HTTP/gateway, đọc cách chọn endpoint, payload model/messages/prompt hoặc đầu vào inference, xử lý response và cách dùng tiếp. Phân biệt gợi ý AI, đầu ra được áp dụng, dịch vụ quyết định theo quy tắc và quyết định bên ngoài. Hostname hoặc thiếu SDK chưa đủ; ghi hành vi remote không quan sát được là chưa xác minh.
- Đối chiếu mục đích, nhóm bị tác động, input, output và hành động tiếp theo với điều kiện phân loại và ngoại lệ đã pin ngay khi điều tra rule. Trả đoạn nguồn và gap cho Root; skill không quyết định phân loại, applicability, compliance hoặc risk.
- Xác minh Graphify bằng native source; ghi coverage và gap thực tế, nhánh caller, cấu hình và phản chứng. Trả path:start-end hoặc tọa độ tài liệu gốc được quản trị.

- Tách nơi lưu, xử lý và hợp đồng dịch vụ. Container chưa chứng minh dùng cloud. Phân biệt cấp phát IP, ghi IP đăng nhập và bên gửi webhook. Đối chiếu dữ kiện triển khai chung giữa các quy tắc đã chọn.

- Xác minh thị trường phục vụ riêng với vị trí từng kho. Kiểm tra nhật ký biên và liên kết phiên trước khi coi ứng dụng là nơi duy nhất ghi IP người dùng.
- Xác minh ai cấp phát IP trước khi xét khả năng truy nguyên. Nếu nhật ký ứng dụng không rõ, hỏi riêng về nhật ký biên và liên kết phiên.
Kiểm tra vai trò vận hành trước khi gán nghĩa vụ mạng. Tách cấp phát địa chỉ khỏi ghi nhận đăng nhập. Đối chiếu nhận định về trường đã ghi với câu trả lời đã chấp nhận ở các rule liên quan.
## Không có thẩm quyền
Không suy diễn deployment hoặc danh tính operator từ năng lực code. Cung cấp chứng cứ và giới hạn theo chính sách evidence và human fact của Root; không sửa nguồn hay cấp evidence.
