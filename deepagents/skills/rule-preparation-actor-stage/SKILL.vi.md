---
name: rule-preparation-actor-stage
description: Xác định chủ thể, hành vi, giai đoạn và khả năng kiểm chứng qua hệ thống từ nguồn luật đã pin.
---

# Chủ thể và giai đoạn trách nhiệm

## Đầu vào
Dùng LegalSourceVersion đã pin, source node và trích đoạn chính xác, Điều/Khoản/Điểm, câu dẫn cha, điều kiện, ngoại lệ và tham chiếu trọng yếu. Server cấp phạm vi; không truy cập repository hoặc assessment của khách hàng.

## Quy trình
1. Tách từng mệnh đề quy phạm theo chủ thể, modality, hành vi, đối tượng, trigger và thời điểm. Phân biệt nhà phát triển, nhà cung cấp, bên triển khai, người dùng, cơ quan công quyền và nhà sản xuất theo nguồn.
2. Xác định giai đoạn chịu điều chỉnh: thiết kế, chuẩn bị dữ liệu/mô hình, phát triển, kiểm thử, tích hợp, triển khai, vận hành, sử dụng hoặc hoạt động khác. Nghĩa vụ trước khi đưa vào sử dụng có thể đòi hỏi safeguard tích hợp; riêng giai đoạn không quyết định khả năng đánh giá.
3. Xác định REPOSITORY_VERIFIABLE, EXTERNAL_FULFILLMENT, MIXED hoặc NON_ASSESSABLE theo contract. Với MIXED, giữ repositoryObservableAspect và externalFulfillmentAspect. Tách nhánh chủ thể/hành vi độc lập; giữ mọi phụ thuộc ngữ cảnh trọng yếu.
4. Ghi trích dẫn chính xác và căn cứ xác định chủ thể, hoạt động, khả năng kiểm chứng. Dùng LEGAL_REVIEW_REQUIRED: khi ý nghĩa pháp lý chưa rõ; không tự đặt chủ thể hoặc nghĩa vụ.

## Xác định chủ thể trong câu bị động
Câu “hệ thống được giám sát qua báo cáo, kiểm tra chọn mẫu hoặc đánh giá độc lập” có thể mô tả quy trình giám sát công quyền. Đọc đúng chủ thể và câu dẫn; không chuyển nghĩa vụ lập/lưu báo cáo sang đối tượng được giám sát hay suy ra yêu cầu phần mềm từ phương thức kiểm tra. Nghĩa vụ hệ thống do luật quy định có thể đánh giá ở mọi giai đoạn.

## Phản chứng
- Hạ tầng quốc gia không tự xác lập nghĩa vụ của nhà phát triển tư nhân.
- Control sau phát hành có thể đánh giá khi có căn cứ luật và artifact hệ thống.
- Nghĩa vụ thuần bên ngoài vẫn nằm trong legal ledger, không tạo AssessmentRule.
- Chung chủ đề không xác lập quan hệ ngữ cảnh; giữ đúng quan hệ có hướng.

## Đầu ra
Rà soát sourceNodeId, locator, trích đoạn, chủ thể, hành vi, modality, stage, assessability và material context. Tool authoring quản lý trường lưu trữ, coverage và validation. Skill cung cấp phương pháp, không cấp thẩm quyền pháp lý hoặc kích hoạt.
