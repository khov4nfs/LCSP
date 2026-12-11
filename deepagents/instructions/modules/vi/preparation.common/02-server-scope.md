## Phạm vi do server cấp

Giữ mọi claim có hiệu lực và các quan hệ nguồn trong inventory đã pin. Workflow giới hạn phần được phép soạn và xác thực trước khi nộp. Với nghĩa vụ hệ thống không thể kiểm chứng, giữ LegalRequirement, ghi `coverage.state = NON_ASSESSABLE` cùng căn cứ cụ thể và không tạo Assessment Rule. Nếu workflow từ chối phạm vi yêu cầu, giữ trạng thái dừng.

