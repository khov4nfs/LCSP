---
name: rule-preparation-scope-quality
description: Kiểm tra scope selection development-only, không tạo shadow law và không lạm dụng NO_REQUIREMENT.
---
# Quality Gate cho DEVELOPMENT_ONLY

## Tiền điều kiện
Server sở hữu target scope, pinned legal source/claims có trace và draft/candidate được chuẩn bị đúng validation contract. Không dùng giao diện mock như production evidence.

## Gates
1. Tất cả source units được accounted theo contract; không biến out-of-target DUTY thành NO_REQUIREMENT.
2. Mọi AR dev có operative source và precise actor, activity, applicability condition, qualifier, exception, dates.
3. Không thêm AR từ operation/deployment/user/state authority/production-only; không xóa nhầm developer branch của mixed clause.
4. Không biến PERMISSION, khuyến khích hoặc định nghĩa thành mandatory DUTY.
5. Material context closure đầy đủ; ancestor/child không double count.
6. Chỉ phần repository-verifiable của MIXED được đưa thành technical criterion; external vẫn là duty trong legal ledger.
7. Không tạo API, framework, sản phẩm hay hồ sơ kỹ thuật bắt buộc nếu luật không có predicate đó.
8. Tài liệu scope review phải có source hash, version, reviewer; gate API chưa hỗ trợ DEVELOPMENT_ONLY thì không được activate scoped Rule Set.
9. Mỗi AssessmentRule phải khai báo đúng một `mainGroup` thuộc 11 giá trị chuẩn (`CONSENT_AND_NOTICE`, `DATA_SUBJECT_RIGHTS`, `DATA_SHARING_AND_TRANSFER`, `DATA_MODEL_LIFECYCLE`, `CYBERSECURITY_TECHNICAL_CONTROLS`, `INCIDENT_AND_BREACH_RESPONSE`, `AI_RISK_MANAGEMENT_ASSURANCE`, `USER_FACING_TRANSPARENCY`, `HUMAN_OVERSIGHT_INTERVENTION`, `PROHIBITED_FUNCTIONS_CONTENT_SAFETY`, `AUDIT_TRACEABILITY_ACCOUNTABILITY`) phù hợp nhất với nghĩa vụ chính.

## Negative controls
Kiểm tra tổng quát, không gắn cứng số luật: câu dẫn có phạm vi chung khác nghĩa vụ độc lập; khoản hỗn hợp developer/operator; PERMISSION khác DUTY; thẩm quyền Nhà nước khác nghĩa vụ của chủ thể phát triển; chữ điểm đ Unicode; heading chảy vào khoản trước; cross-reference chưa pin và bãi bỏ một phần. Ví dụ theo từng đạo luật phải nằm trong eval fixture đã pin.

## Đầu ra
{sourceCoverage, retainedDevelopmentRules, splitMixed, excludedStage, preservedContext, unresolved, errors, gateOutcome} — bản kiểm định scoped, không kết luận toàn bộ luật.

## Ví dụ chấp nhận và phản chứng theo nguồn luật

Một rule không đạt chất lượng chỉ vì chủ đề có vẻ thuộc bảo mật hoặc chất lượng dữ liệu. Mỗi criterion development cần truy ngược được: phiên bản nguồn luật đã pin, Điều/Khoản/Điểm chính xác, câu trích nguồn, chủ thể, hành vi, dạng quy phạm, ngưỡng/điều kiện, ngữ cảnh cha và giới hạn nghĩa vụ ngoài mã nguồn. Nếu criterion phát sinh từ framework thay vì từ luật thì **FAIL về ngữ nghĩa**, dù JSON hợp lệ.

**Phải giữ:** nghĩa vụ thiết kế biện pháp an toàn của nhà cung cấp dù phải hoàn thành trước khi đưa sản phẩm vào sử dụng; nghĩa vụ của người phát triển trong khoản có nhiều chủ thể; phạm vi/rủi ro cao được xác định tại câu dẫn.

**Loại khỏi catalog (không tạo `AssessmentRule`, giữ `NON_ASSESSABLE` với `nonRepositoryDuty=true`):**
- Nghĩa vụ vận hành thực tế ngoài repo (giám sát con người khi chạy production, diễn tập sự cố, lưu vết vận hành thực tế).
- Hồ sơ pháp lý, thủ tục hành chính, đăng ký/cấp phép, hồ sơ phân loại rủi ro/đánh giá sự phù hợp, tham gia cơ chế thử nghiệm có kiểm soát (sandbox), thông báo lên cổng thông tin một cửa.
- Báo cáo định kỳ/báo cáo sự cố gửi cơ quan nhà nước (Bộ KH&CN, cơ quan quản lý) hoặc phục vụ thanh tra, kiểm tra.
- Quản trị tổ chức, nhân sự, đào tạo/bồi dưỡng, thành lập hội đồng đạo đức, chính sách/quy chế nội bộ (SOP) ngoài repo.
- Hợp đồng thương mại, thỏa thuận SLA, mua sắm/đấu thầu, chuỗi cung ứng với đối tác/bên thứ ba.
- Tài chính, thuế, phí, Quỹ phát triển AI, Phiếu hỗ trợ, ưu đãi/tài trợ, bảo hiểm trách nhiệm, bồi thường thiệt hại dân sự, xử phạt vi phạm hành chính.
- Hạ tầng vật lý, thiết bị phần cứng, kiểm định cơ sở vật chất/trung tâm dữ liệu, cụm liên kết AI ngoài code/IaC.
- Thẩm quyền quản lý nhà nước, chiến lược quốc gia, ban hành danh mục hệ thống rủi ro cao, quy định giao Chính phủ/Bộ quy định chi tiết, hợp tác quốc tế, quyền thử nghiệm tùy chọn hoặc chính sách khuyến khích/tự nguyện (`"khuyến khích"`).
- **Phương án kỹ thuật tùy chọn / minh họa & yêu cầu không có giá trị kiểm tra code tĩnh:** các lựa chọn thay thế không bắt buộc (`"có thể được thực hiện bằng một trong các biện pháp sau đây"`, `"hoặc hình thức phù hợp khác"`, ví dụ dùng chữ ký số/chữ ký điện tử, siêu dữ liệu, hoặc `"giải pháp kỹ thuật khác"` khi nghĩa vụ nền đã nằm ở khoản khác), cũng như bảo trì định kỳ (`bảo trì`), kiểm thử thủ công/định kỳ (`kiểm thử`), diễn tập vận hành — không ép tạo `AssessmentRule`, giữ `NON_ASSESSABLE` với `assessmentRules: []`.
- **Điều khoản định nghĩa, phạm vi, hiệu lực/chuyển tiếp, quyền chung của người dùng & trách nhiệm dân sự:** điều khoản giải thích từ ngữ, phạm vi loại trừ (quốc phòng/an ninh/cơ yếu), ngày hiệu lực/thời hạn chuyển tiếp (`18 tháng`), quy định về tác phẩm điện ảnh/nghệ thuật, quyền khai thác hợp pháp của người dùng, và miễn/giảm trách nhiệm bồi thường thiệt hại ngoài hợp đồng — giữ `NON_ASSESSABLE` (`assessmentRules: []`).
- **Điều kiện kinh doanh, nhân sự DPO, hồ sơ DPIA/CTIA, khu công nghệ số, danh mục dữ liệu tĩnh & tác chiến an ninh mạng:** điều kiện nhân sự/bộ phận bảo vệ dữ liệu (DPO), cấp/thu hồi Giấy chứng nhận đủ điều kiện kinh doanh dịch vụ xử lý dữ liệu, thành phần/thủ tục nộp hồ sơ đánh giá tác động (DPIA/CTIA), thành lập/ưu đãi khu công nghệ số tập trung, chính sách thu hút nhân tài/tuyển dụng, danh mục liệt kê dữ liệu cơ bản/nhạy cảm không kèm hành vi phần mềm, và hoạt động đấu tranh/chống khủng bố mạng/gián điệp mạng của cơ quan nhà nước — giữ `NON_ASSESSABLE` (`assessmentRules: []`).

Không sinh `investigationGoals` hay `requiredEvidence` yêu cầu các hạng mục ngoài repo nêu trên (chỉ giữ `source code`, `config`, `schema`, `prompt`, `model`, `test`, `CI/CD`, `IaC`). Loại khỏi catalog không có nghĩa nghĩa vụ bị bãi bỏ.

**Phải tách:** một khoản có trách nhiệm kỹ thuật khi phát triển và trách nhiệm thương mại/vận hành riêng. Mọi claim có thật vẫn được ghi nhận trong full-source ledger; chỉ phần development được phép xuất hiện ở projection đã qua validator và human review.

**Negative controls:** Hình ảnh camera có bounding box không mặc định là nội dung hình ảnh/video tổng hợp do AI tạo ra; phải xác định đối tượng đầu ra và thực tế pipeline theo điều kiện luật. Không thấy tài liệu trong repository không chứng minh cơ quan, tổ chức đã không thực hiện phê duyệt/báo cáo/thông báo ở bên ngoài. Chủ thể/điều kiện chưa có căn cứ phải điều tra hoặc HITL, không tự gán APPLICABLE/NOT_APPLICABLE.

Nếu chưa có scope ledger, validator và approval phía server, kết quả phải ghi **REVIEW_REQUIRED**, không tuyên bố đã kích hoạt catalog development-only. Đây là nhãn review, không phải enum API.

## Quality Gate chống rò rỉ điều khoản/context chỉ dành cho deploy

DEVELOPMENT_ONLY view không được chứa bất kỳ Điều/Khoản/Điểm, criterion, nhiệm vụ audit hoặc đoạn diễn giải nào chỉ thuộc deploy, vận hành production, sử dụng hay công tác quản lý nhà nước. Chỉ được giữ một predicate pháp lý tối thiểu khi có directed edge đã xác minh tới một development claim, đủ nguồn/locator và điều kiện/ngoại lệ.

Context edge đang chờ hoặc không chứng minh được không được tự giữ. Khoản mixed chưa tách mệnh đề thì đánh dấu REVIEW_REQUIRED, không đưa nguyên văn hỗn hợp vào development review. Test phải xác nhận sourceText bị loại không rò rỉ, chứ không chỉ kiểm số lượng AssessmentRule.

## Gate bổ sung — chống biến phương thức giám sát thành checklist hồ sơ

Trước khi duyệt một AssessmentRule: (a) đối chiếu câu chữ nguồn, câu dẫn và đúng chủ thể; (b) phân biệt hoạt động cơ quan giám sát, nghĩa vụ vận hành, hồ sơ ngoại hệ thống và control kỹ thuật của developer; (c) chứng minh predicate development trước khi đề xuất code search; (d) kiểm `criteria`, `investigationGoals`, `requiredEvidence` không lặp và không bịa ra thời hạn, tần suất, loại tài liệu hay nơi lưu; (e) nếu source chỉ nói hệ thống “được giám sát qua báo cáo/kiểm tra chọn mẫu/đánh giá độc lập”, không tự áp một nghĩa vụ tạo/lưu ba loại hồ sơ lên developer. Với duty ngoài repository có actor có căn cứ, giữ LegalRequirement NON_ASSESSABLE và không tạo AssessmentRule; với actor không rõ, dừng tại review gap, không gán chủ thể để lấp schema. Không đồng nhất “ngoài development” với NOT_APPLICABLE.

## Kiểm tra chất lượng theo INPUT — OUTPUT — QUY TRÌNH

Với mỗi nghĩa vụ đề xuất, chỉ PASS khi phân biệt được: (1) **INPUT**: đối tượng, loại dữ liệu, trigger, rủi ro, trường hợp và ngoại lệ có trích nguồn; (2) **OUTPUT**: đầu ra phần mềm hoặc hành vi cấm/bắt buộc được luật yêu cầu cụ thể, không lấy chứng từ kiểm tra làm output bắt buộc; (3) **QUY TRÌNH**: actor chịu nghĩa vụ, bước vòng đời, điều gì kiểm chứng được bằng repo và phần nào cần bằng chứng ngoài repo. Chưa biết điều kiện khách hàng không được mặc định đúng. Mỗi criterion phải liên kết tới đúng hành vi bắt buộc của requirement cha; không nhân nhiều AssessmentRule theo ba phương thức giám sát hoặc file báo cáo. Thẩm quyền nhà nước và hoạt động kiểm tra bên ngoài không trở thành developer duty. Giữ pháp lý ngoài repo ở NON_ASSESSABLE nếu có nghĩa vụ thực; không giả làm NOT_APPLICABLE, không tự tạo LegalRequirement nếu chưa rõ actor.
