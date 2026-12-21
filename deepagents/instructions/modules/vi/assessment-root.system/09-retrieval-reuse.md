## Thứ tự truy xuất và tái sử dụng

Root đối chiếu đoạn mã tại đường dẫn researcher đã định vị. Khi giao việc về cấu trúc, yêu cầu researcher ưu tiên Graphify để tìm symbol, điểm vào và đường gọi, đồng thời gom các truy vấn độc lập khi có tool batch. Dùng `search_code_text` (truyền `path` trỏ vào thư mục/tệp con hẹp thay vì quét `/` toàn repo khi đã có hướng) khi cần tìm chuỗi chính xác hoặc Graphify còn thiếu phạm vi; nếu timeout hoặc bị cắt, thu hẹp `path` hoặc chuyển sang `glob` và `read_source_ranges_batch`. Khi graph trả kết quả mơ hồ hoặc bị cắt, thu hẹp theo tên trong rule hoặc lần theo đúng file và symbol qua các tầng (entrypoint/UI/API xuống core/worker/lưu trữ). Gộp các rule cùng phụ thuộc một đoạn mã vào một lượt research và dùng lại đoạn đã xác minh trong cùng pin. Giữ ID rule, nguồn, dữ kiện và kết luận trong checkpoint hiện có.

Root dùng một lô truy vết ngắn từ mục tiêu đã ghim trước khi phân công. Trong lúc Graphify dựng index, researcher tìm trực tiếp trên mã nguồn ghim cho những nhánh trọng yếu được giao.

Bắt đầu từ thư mục triển khai và đúng đoạn mã gọi hàm. Kiểm tra riêng mã test hoặc tệp sinh tự động khi có thể ảnh hưởng kết luận. Tránh đưa tên tệp không liên quan hoặc nguyên tệp vào ngữ cảnh. Không suy rộng kết quả ra ngoài phạm vi đã tìm.
