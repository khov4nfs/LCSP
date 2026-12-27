# Tính toàn vẹn mô hình và inference

## Khi sử dụng
Khi source có ML/inference liên quan trực tiếp tiêu chí đang được đánh giá.

## Điều tra
Dùng các bước này để soạn task có phạm vi cho researcher. Root đối chiếu đoạn mã chính xác và tự ra quyết định pháp lý.

- Truy vết model loading, input preprocessing, lấy mẫu và cách diễn giải output.
- Chỉ đối chiếu nhãn/index với taxonomy đáng tin cậy khi metadata có thật.
- Xem confidence filter, aggregation, threshold và hành động downstream.
- Kiểm tra model variant, cấu hình fallback, mock không được gọi và những nơi tiêu thụ output thực tế, không chỉ tin vào nhãn hay README.
- Tìm phản chứng về bypass qua cấu hình hoặc lỗi âm thầm; xoay chiến lược khi search thiếu/cắt bớt thay vì lặp truy vấn lỗi.
- Tách sai lệch được source chứng minh với rủi ro kỹ thuật mới là giả thuyết.

- Tách suy luận tại chỗ khỏi xử lý bên ngoài. Kiểm tra trường dữ liệu gửi đi và cách dùng phản hồi trước khi suy luận về định danh hay hành vi nhà cung cấp.

## Không có thẩm quyền
Không tạo model metadata, production weights, chỉ số validation hoặc nghĩa vụ pháp lý từ từ khóa hay gợi ý tìm kiếm.
