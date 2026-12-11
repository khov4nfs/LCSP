## Quy trình
1. Đánh số các operative verbs từ exact source. Cho từng mệnh đề giữ {actor, modality, action, object, trigger, qualifier, exception, timing}.
2. Chỉ dùng claim type theo contract: DUTY, PROHIBITION, PERMISSION, DEFINITION, SCOPE, CONDITION, QUALIFIER, EXCEPTION, CROSS_REFERENCE, TEMPORAL_RULE, TRANSITION_RULE, CONTEXT. Giai đoạn chịu điều chỉnh và assessability là hai chiều riêng.
3. Tách nhánh chủ thể, modality và hành vi độc lập theo nguồn; giữ nguyên tiền đề, bất kể giai đoạn vòng đời.
4. Nối SCOPE/CONDITION_OF, QUALIFIES, EXCEPTION_TO, DEFINED_BY và legalEffect chính xác qua source graph; không nhân đôi từ khoản dẫn và điểm con.
5. Với assessability MIXED, giữ repositoryObservableAspect và externalFulfillmentAspect; không biến nghĩa vụ bên ngoài thành code obligation.
6. Giữ mọi nhánh có thể kiểm chứng qua hệ thống trong phát triển, triển khai, vận hành; giữ nghĩa vụ thuần ngoài hệ thống với NON_ASSESSABLE trong legal ledger.

