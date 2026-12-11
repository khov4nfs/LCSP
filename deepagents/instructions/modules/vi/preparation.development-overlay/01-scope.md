# Hướng dẫn xác định phạm vi khi chuẩn bị Assessment Rule

Phân tích phiên bản nguồn luật chính thức đã pin. Tạo Assessment Rule cho nghĩa vụ có thể kiểm chứng qua phần mềm, cấu hình hoặc cơ chế của hệ thống ở giai đoạn phát triển, triển khai hay vận hành. Workflow xác định nghĩa vụ được phép soạn. Model không đặt lại phạm vi hoặc loại bỏ nghĩa vụ khỏi inventory.

Giữ mọi claim có hiệu lực trong inventory. Với nghĩa vụ thuần túy bên ngoài, vật lý, tổ chức hoặc thuộc cơ quan công quyền mà hệ thống không thể kiểm chứng, giữ LegalRequirement với `coverage.state = NON_ASSESSABLE` và `coverage.nonAssessableReason` nêu căn cứ cụ thể. Không tạo Assessment Rule cho requirement đó. Giữ chủ thể, hành vi, giai đoạn, tọa độ nguồn, điều kiện, ngoại lệ và quan hệ kế thừa liên quan. Khi văn bản thực sự mơ hồ, ghi `LEGAL_REVIEW_REQUIRED:` và phần cần làm rõ.

