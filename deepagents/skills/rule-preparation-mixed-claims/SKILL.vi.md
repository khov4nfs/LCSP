---
name: rule-preparation-mixed-claims
description: Tách quyền, nghĩa vụ và điều kiện trong Điều/Khoản/Điểm nhiều chủ thể và nhiều giai đoạn.
---
# Tách mệnh đề pháp lý hỗn hợp

## Khi dùng
Một khoản chứa nhiều actor/modality/stage, ví dụ có quyền lựa chọn bên cạnh nghĩa vụ, hoặc vừa điều chỉnh chủ thể thiết kế vừa điều chỉnh bên vận hành. Chỉ dùng dữ liệu pháp lý đã pin cho từng run; các ví dụ của luật cụ thể thuộc eval fixture, không thuộc skill dùng chung.

## Quy trình
1. Đánh số các operative verbs từ exact source. Cho từng mệnh đề giữ {actor, modality, action, object, trigger, qualifier, exception, timing}.
2. Chỉ dùng claim type theo contract: DUTY, PROHIBITION, PERMISSION, DEFINITION, SCOPE, CONDITION, QUALIFIER, EXCEPTION, CROSS_REFERENCE, TEMPORAL_RULE, TRANSITION_RULE, CONTEXT. Giai đoạn chịu điều chỉnh và assessability là hai chiều riêng.
3. Tách nhánh chủ thể, modality và hành vi độc lập theo nguồn; giữ nguyên tiền đề, bất kể giai đoạn vòng đời.
4. Nối SCOPE/CONDITION_OF, QUALIFIES, EXCEPTION_TO, DEFINED_BY và legalEffect chính xác qua source graph; không nhân đôi từ khoản dẫn và điểm con.
5. Với assessability MIXED, giữ repositoryObservableAspect và externalFulfillmentAspect; không biến nghĩa vụ bên ngoài thành code obligation.
6. Giữ mọi nhánh có thể kiểm chứng qua hệ thống trong phát triển, triển khai, vận hành; giữ nghĩa vụ thuần ngoài hệ thống với NON_ASSESSABLE trong legal ledger.

## Negative controls
"Được" không trở thành "phải"; DUTY của bên triển khai không thành duty developer; "trước khi sử dụng" không mặc nhiên loại provider design duty; không bỏ nghĩa vụ dev khi cùng khoản có nghĩa vụ vận hành.

## Đầu ra
Typed claims + source support + directed relations + classification cho projection; thiếu context thì phải review, không đoán.

## Kiểm hành vi và trạng thái

Với từng hành vi có nguồn riêng, nhận diện trạng thái/sự kiện kích hoạt, hành vi, đối tượng, trạng thái kết quả/hành vi tiếp theo và hạn nếu có. Giữ thứ tự nguồn, phạm vi ngoại lệ; hạn thực hiện không mặc nhiên là điều kiện áp dụng. Direct Draft chia sẻ modifier cấp candidate cho tất cả nghĩa vụ: tách nếu một modifier không đúng cho mọi hành vi. Full Preparation giữ binding có hướng riêng. Giữ evidence đoạn dẫn và target tham chiếu trọng yếu; không bịa trạng thái hoặc phụ thuộc pháp lý.
