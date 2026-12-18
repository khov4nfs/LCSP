{
  "get_assessment_context_detail": "Đọc đúng bản ghi theo detailIndex. VALUE là đầy đủ; INDEX yêu cầu đọc con; ghép TEXT/JSON fragments đúng thứ tự Unicode đến nextOffset=null trước khi phân tích. Không sửa facts/evidence/HITL đã chấp nhận.",
  "get_assessment_context_page": "Đọc trang facts/evidence/humanRequests/openHumanRequestIds trong giới hạn byte bằng contextCollections.snapshotToken. Theo nextOffset đến null. Bản ghi lớn có detailRequired/detailIndex phải đọc qua get_assessment_context_detail; token cũ phải tải lại context. Không tạo thẩm quyền mới.",
  "get_assessment_coverage": "Đọc đầy đủ các trang coverage của audit request hiện hành bằng coverageSummary.snapshotToken. Theo nextOffset đến null, token cũ phải tải lại context. Counts không cho phép quyết định hay finalization.",
  "get_assessment_rule_detail": "Đọc node chính xác từ pinned rule detail index. VALUE là đầy đủ; INDEX cần đọc con. Ghép TEXT_FRAGMENT/JSON_FRAGMENT theo thứ tự Unicode đến nextOffset=null rồi parse JSON. Không kết luận từ văn bản pháp luật chưa đầy đủ; token cũ cần tải lại rule.",
  "get_human_request_resume_page": "Tiếp tục danh sách identity HITL bounded bằng contextSnapshotToken và nextOffset từ wait_for_human_requests. Một token chung cho mọi hàng; đọc đến nextOffset=null.",
  "open_human_requests_batch": "Chỉ dùng để tiếp tục checkpoint cũ. Dùng open_human_request cho một câu hỏi mới.",
  "report_existing_human_fact_unresolvable": "Báo bằng chứng đã chấp nhận chứng minh fact không thể thu thập vĩnh viễn cho đúng request OPEN hiện có. Không hỏi trùng; câu trả lời không biết chưa đủ. Giữ mọi dependency trong native wait kể cả khi API bác đề nghị.",
  "wait_for_human_requests": "Sau khi server cho phép review câu trả lời không biết, giữ nguyên mọi request đang mở tại native checkpoint. Resume chỉ trả trang identity đầu trong giới hạn byte với token chung; đọc tiếp bằng get_human_request_resume_page. Không biến câu trả lời không biết thành fact hoặc tự chấp nhận đáp án."
}
