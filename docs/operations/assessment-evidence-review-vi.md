# Đối chiếu căn cứ cho các rule lưu trữ và quyền của người dùng

Tài liệu rà soát ngày 29/12/2026. Đây là hướng dẫn chuẩn bị nguồn. Agent chỉ dùng văn bản đã ghim trong phiên bản pháp lý của assessment.

## Nguồn cần bổ sung

Phiên bản `legal-library.v3` có Luật 116/2025/QH15 và Luật 91/2025/QH15. Danh sách tám văn bản chưa có [Nghị định 333/2026/NĐ-CP](https://vanban.chinhphu.vn/?classid=0&docid=219244&pageid=27160), có hiệu lực từ 19/08/2026.

[Bản PDF ký số trên Cổng Chính phủ](https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/8/333_2026_nd-cp_19082026-signed.signed.pdf) có 39 trang. SHA-256 của bản đối chiếu là `59c61cc5086cf8eb10f58f036fb7f00d67030f67ae5a1d1d074f18b4f3bea60e`. Tệp là bản quét, cần so khớp nội dung trích xuất với trang gốc trước khi phê duyệt.

| Điều khoản cần rà soát | Đối chiếu khi xây dựng phiên bản mới |
| --- | --- |
| Điều 16 khoản 6, trang 23 và Điều 20 khoản 3, trang 27 | Đối chiếu phạm vi nhật ký với Điều 25 khoản 2 điểm b Luật 116. Kiểm tra khả năng truy xuất tối thiểu 12 tháng, trường tài khoản, thời điểm, IP và cổng nguồn liên quan. Việc không cài tự xóa chưa xác lập khả năng truy xuất. |
| Điều 19 và Điều 20 khoản 1, trang 25–26 | Tách từng nhóm dữ liệu, doanh nghiệp trong nước và nước ngoài, nơi lưu, điều kiện và mốc nhận yêu cầu. Không áp dụng đại trà mốc tối thiểu 24 tháng cho mọi dữ liệu, nhật ký hoặc thời điểm đóng tài khoản. |
| Điều 25 khoản 2 điểm d và Điều 41 khoản 5 [Luật 116](https://datafiles.chinhphu.vn/cpp/files/vbpq/2026/01/luat116-2025.pdf) | Tách lưu hồ sơ sau ngừng dịch vụ với định danh IP. Xác minh vai trò của bên cung cấp và khả năng ghép dữ liệu từ biên mạng theo phiên. |
| Điều 3, 10, 11, 14 và 19 [Luật 91](https://datafiles.chinhphu.vn/cpp/files/vbpq/2025/7/91qh.signed.pdf) | Xác định dữ liệu cá nhân cụ thể, vai trò, mục đích, ngoại lệ và từng thời điểm thu, rút đồng ý, kết thúc mục đích hoặc nhận yêu cầu xóa. Tách dữ liệu được phép giữ lại với phần phải xóa. |

## Kiểm tra trước khi áp dụng

1. Chuẩn bị nguồn trong phiên bản mới, kiểm tra hiệu lực, điều kiện và liên kết điều khoản tại ngày đánh giá. Giữ nguyên phiên bản đã ghim cho lịch sử.
2. Kiểm tra liên kết nguồn của các rule sau khi nhập thử. Thiếu căn cứ pháp lý sau khi tra cứu có giới hạn cần được ghi nhận bằng `PINNED_LAW`. Chỉ hỏi người vận hành về thực tế họ có thể xác nhận.
3. Đánh giá lại 12 rule bằng phiên bản mới, tắt tái sử dụng quyết định cho lượt kiểm chứng. Đối chiếu lời trả lời với đúng câu hỏi, bằng chứng từng tiêu chí và rủi ro phụ thuộc trước khi mở rộng phạm vi.
