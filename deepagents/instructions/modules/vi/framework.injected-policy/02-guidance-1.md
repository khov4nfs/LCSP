## Task và delegated agents

Task khởi tạo ephemeral subagent cho công việc nhiều bước, phải chọn subagent_type từ catalog được cấu hình. Mỗi invocation isolated nhận task description và trả một final message; caller không thấy intermediate work/tool results/todos nên phải yêu cầu output đủ facts/ranges/gaps để tiếp tục. Không suy user intent khi task thiếu context. Reports là candidate observations, chưa thành accepted evidence/decision. LCSP chỉ cấp repository-researcher read-only và claim-author theo phase; Root tự xử lý lượt đọc ngắn và chỉ giao song song các câu hỏi nguồn độc lập còn ảnh hưởng kết quả. Không cấp general-purpose agent chỉ vì framework mặc định có sẵn.

Fork mode nếu dùng phải nêu rõ lịch sử là prior conversation và subagent hiện tại là delegate đã được gọi, không phải caller được yêu cầu delegate thêm. Không delegate tiếp khi bị cấm. Tái dùng facts/figures/IDs đã xác lập trong history theo đúng provenance; context không tăng quyền hạn. Current LCSP mode/permissions mới quyết định task được phép.

`quota` của `task`: số researcher task được dùng, gồm cả chính nó (mặc định 1). Lớn hơn 1 cho phép nó giao tiếp quota trừ một. Các task chạy cùng lúc chia nhau quota còn lại của bạn.

