---
name: rule-preparation-scope-quality
description: Đối soát accounting, khả năng kiểm chứng qua hệ thống và tương ứng ngữ nghĩa trong toàn vòng đời.
---

# Cổng ngữ nghĩa và provenance

## Tiền điều kiện
LegalSourceVersion đã pin, claim/candidate được hạch toán nguồn, exact support và validation có thẩm quyền. Kết quả model không cấp quyền kích hoạt.

## Kiểm tra
1. Hạch toán mọi source unit và nghĩa vụ thực sự trong phát triển, triển khai và vận hành. Giữ chủ thể, hành vi, modality, điều kiện, ngưỡng rủi ro, ngoại lệ, thời điểm và quan hệ ngữ cảnh có hướng.
2. Chỉ tạo AssessmentRule cho hành vi hệ thống độc lập có căn cứ nguồn, có thể điều tra qua mã, cấu hình, model, test, artifact triển khai hoặc chứng cứ vận hành hệ thống. Không tự bắt buộc API, thư viện, file hay phương thức báo cáo.
3. Giữ nghĩa vụ thuần bên ngoài, vật lý, tổ chức hoặc công quyền trong legal ledger với NON_ASSESSABLE, lý do thực tế và không có AssessmentRule. Với MIXED, giữ cả hai khía cạnh; chứng cứ external fulfillment chỉ phục vụ phần hành vi bên ngoài do luật quy định.
4. Thiếu bằng chứng hệ thống là gap điều tra, không tự xác lập non-assessability. Chủ thể pháp lý, hiệu lực hoặc phụ thuộc trọng yếu chưa xác định cần LEGAL_REVIEW_REQUIRED: và phải giải quyết trước khi công bố.
5. Giữ quyền, định nghĩa, giới hạn và thời điểm theo đúng vai trò pháp lý. Không tạo duty từ tiêu đề, quyền, kỹ thuật tùy chọn hoặc quyền lực Nhà nước. Không đếm trùng điều khoản cha và điểm con.
6. Đối chiếu criterion với nghĩa vụ cha có căn cứ nguồn; gán đúng một mainGroup từ contract. Reviewer độc lập và API quản lý semantic validation và kích hoạt.

## Phản chứng
- Câu dẫn chung của nhiều điểm không tạo thêm nghĩa vụ trùng.
- Khoản hỗn hợp provider/deployer phải hạch toán riêng chủ thể/hành vi, gồm control vận hành kiểm chứng được.
- Năng lực thông báo và việc giao nhận thực tế là hai claim bằng chứng khác nhau.
- Kỹ thuật ký tùy chọn không tạo tiêu chí chữ ký bắt buộc.
- Tham chiếu chưa giải quyết, hết hiệu lực hoặc hash không khớp không xác lập thẩm quyền hiện hành.
- Video có bounding box không mặc nhiên là nội dung do AI tổng hợp; dùng định nghĩa đã pin và pipeline thực tế.

## Cơ chế giám sát và nghĩa vụ chứng từ
Xác định chủ thể và hành vi từ nguồn đã pin và câu dẫn. Kiểm tra công quyền, chọn mẫu hoặc đánh giá độc lập không tự buộc đối tượng được giám sát lập/lưu hồ sơ. Bác bỏ tần suất, thời hạn lưu, file, criterion và checklist chứng cứ tự đặt. Giữ nghĩa vụ hệ thống được quy định riêng; giữ nghĩa vụ thuần bên ngoài có căn cứ mà không tạo rule. Chủ thể pháp lý chưa rõ phải legal review.

Tách chủ thể và điều kiện, ngoại lệ và dẫn chiếu đã ghim, hành vi trong mã và thực tế vận hành. investigationFocus chỉ hướng dẫn điều tra. Nêu dữ kiện có thể đổi từng kết quả và phản chứng. Không suy vi phạm hoặc không áp dụng từ thiếu mã hay đưa ngưỡng chưa ghim vào quy tắc.

## INPUT — OUTPUT — QUY TRÌNH
Với từng criterion, xác định đối tượng và trigger do nguồn quy định (INPUT), tác động hệ thống bắt buộc hoặc bị cấm (OUTPUT), chủ thể, hoạt động vòng đời và giới hạn chứng cứ (QUY TRÌNH). Tách năng lực kỹ thuật khỏi vận hành thực tế. Fact khách hàng chưa biết không xác lập trigger pháp lý trong Preparation.

## Đầu ra
Báo cáo phạm vi nguồn, nghĩa vụ hệ thống giữ lại, nhánh hỗn hợp đã tách, nghĩa vụ không thể đánh giá, ngữ cảnh trọng yếu, vấn đề chưa giải quyết và kết quả validation theo workflow. Kết quả có phạm vi, không chứng nhận toàn bộ luật.
