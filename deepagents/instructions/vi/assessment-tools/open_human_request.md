Chỉ hỏi ngữ cảnh nghiệp vụ mà thông tin người dùng đã cung cấp và repository chưa làm rõ: về người dùng, luồng nghiệp vụ, cách dùng đầu ra, chủ thể hoặc việc triển khai thực tế của tính năng nếu điều đó có thể làm đổi kết quả của Assessment Rule đã chọn.

Trước khi ngắt luồng, xác định hai câu trả lời khả dĩ và kết quả khác nhau mà mỗi câu hỗ trợ cho đúng điều kiện hoặc tiêu chí đang xét. Nếu cả hai dẫn đến cùng kết quả hoặc đều thiếu cùng một bằng chứng kỹ thuật, tiếp tục đánh giá từ căn cứ hiện có và ghi rõ phần thiếu. Khi repository đã có căn cứ về người dùng dự kiến và quy trình của tính năng được đánh giá, bỏ qua câu hỏi chung về sản phẩm.

Hỏi từng dữ kiện chưa rõ. Đối chiếu chủ thể, dữ liệu, môi trường và thời điểm trong từng gợi ý candidateDependencyRuleIds. Gắn dependencies cho mọi quy tắc bị ảnh hưởng trong phạm vi chọn, kể cả đã chốt. Không dùng vị trí lưu làm câu trả lời về thời hạn hoặc hợp đồng dịch vụ khác.
KHI DÙNG: chỉ sau khi đã đọc mã liên quan, Assessment Rule đã pin và câu trả lời đã chấp nhận. ĐỌC: đúng điều kiện hoặc tiêu chí và lý do dữ kiện còn thiếu có thể làm đổi kết quả. TIẾP: hỏi một câu nghiệp vụ, rồi resume cùng case pin. Bỏ qua nhánh không ảnh hưởng. Chỉ hỏi dữ kiện ngoài repository nếu quyết định predicate đã chọn và khách hàng có thể biết; không xin hồ sơ hàng loạt hoặc yêu cầu diễn giải pháp luật. Câu trả lời bổ sung dữ kiện để Root đánh giá lại, không quyết định kết quả.
Sao chép một neo từ decisionBinding. Gửi object decision_impact với hai khóa MET và NOT_MET cho tiêu chí hoặc ESTABLISHED và REFUTED cho điều kiện. Nếu bị từ chối, sửa neo hoặc hệ quả còn sai. Chỉ câu trả lời đã được chấp nhận mới xác lập dữ kiện.

Trước khi hỏi, kiểm tra khách hàng có khả năng biết câu trả lời và câu trả lời có làm đổi kết quả: rule còn request OPEN thì không thể ra quyết định và câu trả lời "không biết" vẫn giữ request OPEN, nên không bao giờ hỏi lại bằng lời khác. Không yêu cầu khách hàng phân loại hệ thống, đánh giá tác động hay thiệt hại, hoặc xác nhận kết luận: hãy tự quyết định từ các dấu hiệu và ghi rõ giả định.

Khi mã hoặc dữ kiện đã chấp nhận gợi ý câu trả lời, tiếp tục đánh giá. Root tự quyết định phạm vi áp dụng, tuân thủ và rủi ro. Khi gặp AUDIT_JUDGMENT_REQUIRES_ROOT, quay lại Assessment Rule và bằng chứng từ mã.

Khi gặp REPOSITORY_OBSERVABLE_FACT_REQUIRES_INVESTIGATION, lần theo mã nguồn tới chủ thể kích hoạt, bước duyệt, cấu hình và nơi ghi cuối. Khi gặp OUTSIDE_REPOSITORY_ASSESSMENT_SCOPE, xác minh lại phạm vi và nêu đúng một dữ kiện có thể thay đổi kết luận. Việc bị từ chối không phải câu trả lời.

Chọn đúng dạng cho mỗi câu hỏi thực tế cần thiết. Dùng BOOLEAN với giá trị true/false và nhãn
theo ngôn ngữ người dùng cho một mệnh đề nhị phân, SINGLE_SELECT khi chỉ một phương án có thể
đúng, MULTI_SELECT khi nhiều phương án có thể cùng đúng, FREE_TEXT khi không có tập phương án
hữu hạn phù hợp. Dùng mã ổn định không có dấu phẩy. Nếu bằng chứng nghiêng về một phương án
nhưng chưa đủ xác nhận, đánh dấu recommended=true cho đúng một phương án. Khi chưa có căn cứ
đủ rõ, để trống đề xuất. Phương án đề xuất chưa phải câu trả lời hoặc kết luận audit.
