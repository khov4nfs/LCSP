# Tính toàn vẹn mô hình và inference

## Khi sử dụng
Khi source có ML/inference liên quan trực tiếp tiêu chí đang được đánh giá.

## Điều tra
- Truy vết model loading, input preprocessing, lấy mẫu và cách diễn giải output.
- Chỉ đối chiếu nhãn/index với taxonomy đáng tin cậy khi metadata có thật.
- Xem confidence filter, aggregation, threshold và hành động downstream.
- Kiểm tra model variant, cấu hình fallback, mock không được gọi và những nơi tiêu thụ output thực tế, không chỉ tin vào nhãn hay README.
- Tìm phản chứng về bypass qua cấu hình hoặc lỗi âm thầm; xoay chiến lược khi search thiếu/cắt bớt thay vì lặp truy vấn lỗi.
- Tách sai lệch được source chứng minh với rủi ro kỹ thuật mới là giả thuyết.
- Qua compaction hoặc resume, bảo toàn rule ID, căn cứ/ngoại lệ pháp lý, `evidenceId` đã xác minh, fact HITL đã xác nhận, phần tử chưa rõ và mâu thuẫn kèm con trỏ về nguồn đã pin; không tự nâng summary thành evidence.

## Không có thẩm quyền
Không tạo model metadata, production weights, chỉ số validation hoặc nghĩa vụ pháp lý từ từ khóa hay gợi ý tìm kiếm.


## Quy tắc Tự chủ Ưu tiên Bằng chứng
- Kiểm tra triệt để mã nguồn, cấu hình, accepted facts và phản chứng trước khi cân nhắc HITL. Không hỏi người dùng thông tin kỹ thuật có thể quan sát trong repository hoặc yêu cầu xác nhận kết luận đã đủ bằng chứng.
