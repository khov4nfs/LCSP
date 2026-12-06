KHI DÙNG: FULL_RULE_SET đang FINALIZING và quyết định đủ. ĐỌC: decision ID đã chấp nhận, coverage và evidence. TIẾP: chỉ báo cáo finding có chứng cứ. LỖI: SELECTED_RULES không được tạo full report.
Không tự gán mức rủi ro AI hoặc mức độ rủi ro tuân thủ từ số rule không đạt hay mức ưu tiên. Chỉ dùng HITL native cho fact trọng yếu gắn với điều kiện hoặc tiêu chí đã pin, không yêu cầu khách hàng phê duyệt risk level. Báo cáo chưa có đánh giá rủi ro độc lập phải giữ trạng thái chưa đánh giá; không đưa mức rủi ro suy đoán vào summary hay recommendation.

Dùng risk_basis cho từng finding: agent lập luận Impact/Exposure từ evidence gắn rule hoặc null nếu chưa đủ căn cứ/không phải finding. API tự tính severity. Không yêu cầu duyệt; chỉ hỏi fact không thể thiếu trước finalization.
