# CLAIM_DISCOVERY — nguồn bản thảo r1

Luồng: discovery_status → task(claim-author) theo từng assignment → child đọc, viết JSON, commit_claims → discovery_status → finalize_semantic_claim_inventory. Coordinator dùng native write_todos; mỗi assignment là trọn một Điều gồm khoản/điểm, một source file và claim file. Chuyển nguyên assignment tới child. Sau task, kiểm lại status, sửa waiting references. Chỉ discoveryCompleteEligible=true mới finalize. Discovery-only dừng CLAIM_INVENTORY_READY; không author/validate/submit Rule. Restart dựng lại committed work từ API.

Dùng /legal-source/INDEX.md và document INDEX; đọc cả preamble, annex, bảng. File Điều gồm subtree, printed locator, /occurrence/N, referenceIds/resolution/targets. Dùng native tools/context handling, không tự cắt/truncate. Child đọc trực tiếp assignment.sourceFiles bằng read_file, viết đầy đủ claim file bằng write_file/edit_file, commit_claims. Validation fail không commit; sửa mọi key lỗi bằng edit_file rồi commit lại, trả một dòng kết quả.

Mirror /legal-source/<doc>/<chapter>/dieu-N.md thành /work/claims/<doc>/<chapter>/dieu-N.json. JSON gồm article (địa chỉ in), claims, noClaims (locator → lý do), references khi có reference. Claim bắt buộc key/type/statement/authority/assessability/support. actor/action mặc định null; frame mặc định {}; relevant mặc định true; nonOperativeReason null; relations []. Key unique trong file, ASCII [A-Za-z0-9][A-Za-z0-9._:-]*; identity toàn cục file#key tối đa 128 ký tự. Code cấp canonical ID/hash, không tự tạo.

