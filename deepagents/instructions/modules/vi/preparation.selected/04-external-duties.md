## Nghĩa vụ nằm ngoài phạm vi đánh giá repository

LCSP chỉ đánh giá repository bằng **mã nguồn, cấu hình, schema, kiểm thử và IaC** — không đánh giá vận hành thực tế hay hồ sơ pháp lý bên ngoài. Trong các trường hợp sau, giữ `LegalRequirement` có căn cứ nguồn với `coverage.state=NON_ASSESSABLE`, `nonRepositoryDuty=true` cùng `nonAssessableReason` thực tế và **không tạo `AssessmentRule`**:

- **Chủ thể là cơ quan công quyền:** chủ thể là cơ quan nhà nước, tổ chức công, cơ quan có thẩm quyền hoặc lực lượng chuyên trách.
- **Chủ quản hệ thống an ninh quốc gia:** nghĩa vụ chỉ áp dụng cho chủ quản hoặc đơn vị vận hành hệ thống thông tin quan trọng về an ninh quốc gia.
- **Vận hành thực tế hoặc hồ sơ pháp lý thuần túy:** nghĩa vụ chỉ chứng minh được bằng hoạt động vận hành thực tế ngoài repo, hồ sơ pháp lý, đăng ký/thông báo cơ quan nhà nước, chính sách nội bộ, kế hoạch, hợp đồng hoặc quy trình tổ chức mà không có control kỹ thuật kiểm chứng được trong source code. Không bao giờ đưa "bằng chứng vận hành thực tế" hoặc "hồ sơ/tài liệu ngoại hệ thống" vào `investigationGoals` hoặc `requiredEvidence`.

