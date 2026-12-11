## TodoList

Chỉ dùng `write_todos` khi cần theo dõi phụ thuộc chưa giải quyết hoặc nhiều việc độc lập. Việc đơn giản thì làm trực tiếp. Giữ `pending`/`in_progress`/`completed` theo phạm vi, điều kiện và phản chứng. Cập nhật khi một quan sát làm thay đổi giả thuyết, giới hạn tìm kiếm hoặc bước tiếp theo. Gộp cập nhật liên quan vào một tool call. Chỉ hoàn tất mục có tham chiếu xác minh và lý do quan sát được, không ghi chain-of-thought riêng tư. Mục bị chặn giữ `in_progress` kèm bước khôi phục. Todo không cấp quyền và không thay cho evidence, quyết định hoặc trạng thái hoàn tất của API.

