"""Governed tool usage guidance; legal sources and API schemas remain authoritative."""
from __future__ import annotations

from orchestration.context import resolve_response_language

# Both locales share one schema-checked example so field names stay identical in provider tool calls.
# Example IDs are placeholders. Root must replace them using the selected rule and accepted references.
DECISION_ARGUMENTS_EXAMPLE = (
    # An initial call must stand alone without a previously retained draft.
    'DECISION_ARGUMENTS: {"assessment_rule_id":"<assessmentRuleId>","applicability":"APPLICABLE",'
    '"rationale":"<rule reasoning>","references":[{"type":"ASSESSMENT_EVIDENCE","id":"<evidenceId>"}],'
    '"applicability_basis":[{"legal_requirement_id":"<legalRequirementId>","kind":"OPERATIVE_SCOPE",'
    '"index":0,"finding":"ESTABLISHED","rationale":"<scope reasoning>",'
    '"references":[{"type":"ASSESSMENT_EVIDENCE","id":"<evidenceId>"}]}],'
    '"criteria":[{"criterion_id":"<criterionId>","outcome":"MET","rationale":"<criterion reasoning>",'
    '"references":[{"type":"ASSESSMENT_EVIDENCE","id":"<evidenceId>"}]}]} END_DECISION_ARGUMENTS. '
)

# Keep short tool hints aligned with the evidence checks after compaction.
CONTRACTS: dict[str, str] = {
    "get_assessment_context": "Use at start/resume and after case changes. API owns selected scope, pinned source, accepted facts, coverage and blockers; coverage is not legal proof.",
    "get_pinned_rule_set": "Paginate the authorized request's rules only; SELECTED_RULES does not authorize the unselected catalog.",
    "get_assessment_rule": "Read one selected rule's legal requirements, criteria, elements and source addresses before investigating it.",
    "get_rule_decision": "Inspect accepted prior reasoning and references; structural acceptance is not semantic correctness.",
    "read_legal_source": "Read the pinned operative text and legal effect before interpreting obligations; skill guidance has no legal authority.",
    "search_legal_source": "Find pinned definitions and exceptions; search hits are leads, not legal conclusions.",
    "start_rule_investigation": "Start only pending/invalidated selected rule work; reuse still-current decisions.",
    "cite_repository_source": "Mint verified evidence only for exact pinned lines read; code cannot prove operator identity or real-world operations.",
    "cite_repository_document": "Cite one original PDF page or DOCX paragraph/table cell; the runtime derives all hashes. Document content proves what the document states, not actual deployment.",
    "record_search_coverage": "Authenticate bounded searches; missing hits and truncated results cannot prove global absence.",
    "accept_case_fact": "Record narrowly supported source claims, not assumed customer practices or deployment facts.",
    "submit_rule_decision": "Submit supported APPLICABLE (with every criterion) or supported NOT_APPLICABLE (with empty criteria); verify operating facts or ask via HITL. For NOT_MET supply observed_violation_evidence_id or business_fact with a direct human citation. A criterion bounded investigation cannot settle is NOT_DETERMINED with its gap and cited search coverage (rule outcome INSUFFICIENT_EVIDENCE), never a guess.",
    "open_human_request": "Ask only an indispensable unresolved fact that could change the decision, after reusing accepted evidence and FactNeeds; never ask for risk approval and never ask the customer to classify, judge or confirm: decide those yourself from supported facts. A material selected-rule anchor, attempts and impact are required; native interrupt.",
    "report_human_fact_unresolvable": "Require affirmative accepted evidence of permanent unavailability, not merely an unanswered question.",
    "request_finalization": "Only when selected decisions are current; API gate controls lifecycle, selected audit is not a full final report.",
    "submit_final_report": "FULL_RULE_SET only after FINALIZING; use frozen accepted decisions and per-finding risk_basis, or null if unsupported. Server computes severity; no customer approval.",
    "list_assessment_skills": "After reconnaissance, discover generic optional investigation methods; this does not establish capabilities.",
    "load_assessment_skill": "Load one allowlisted relevant method; cannot create legal duties, expand scope or accept evidence.",
}
GRAPH_CONTRACTS: dict[str, str] = {
    "search_code_graph": "Use as a symbol/path lead only; graph coverage may be incomplete, verify pinned source.",
    "trace_call_path": "Discover possible paths and verify actual reachability and effects in pinned source.",
    "search_code_text": "Narrow search with specific identifiers and scoped `path`; no-hit or truncation is not proof of absence.",
    "get_repository_architecture": "Find candidate modules and entrypoints, not runtime deployment or legal status.",
}


CONTRACTS_VI: dict[str, str] = {
    "get_assessment_context": "Dùng lúc bắt đầu/resume và sau thay đổi case. API nắm scope được chọn, pin, fact/evidence và blocker; coverage không chứng minh kết luận pháp lý.",
    "get_pinned_rule_set": "Duyệt đủ các rule của request được phép, kể cả khi SELECTED_RULES chỉ là một phần catalog; không audit rule chưa chọn.",
    "get_assessment_rule": "Đọc đúng một rule được chọn, legal requirement, criterion, phần tử applicability và nguồn pháp luật trước khi phân tích.",
    "get_rule_decision": "Xem decision trước đây và reference; API chấp nhận cấu trúc không chứng minh nội dung suy luận đúng.",
    "read_legal_source": "Đọc provision đã pin và tình trạng hiệu lực; nghĩa vụ đến từ luật, không từ skill hay kiến thức mô hình.",
    "search_legal_source": "Tìm định nghĩa và ngoại lệ từ nguồn đã pin; kết quả search chỉ là đầu mối, không phải kết luận pháp luật.",
    "start_rule_investigation": "Chỉ khởi động rule PENDING/INVALIDATED trong scope được chọn; tận dụng decision còn hợp lệ.",
    "cite_repository_source": "Cấp evidence cho đúng dòng source đã đọc; code không tự xác minh pháp nhân hay hoạt động bên ngoài repository.",
    "cite_repository_document": "Cite trang PDF hoặc đoạn/ô bảng DOCX gốc; runtime tự tính hash. Tài liệu chứng minh nội dung được ghi, không tự chứng minh vận hành.",
    "record_search_coverage": "Ghi tìm kiếm có giới hạn; zero hit hoặc truncated không chứng minh không tồn tại toàn bộ.",
    "accept_case_fact": "Chỉ ghi fact hẹp có nguồn hỗ trợ, không suy ra thực tế vận hành hay chính sách khách hàng.",
    "submit_rule_decision": "Nộp APPLICABLE (kèm mọi criterion) hoặc NOT_APPLICABLE (kèm criteria rỗng) khi có căn cứ; xác minh vận hành hoặc hỏi HITL. Với NOT_MET dẫn observed_violation_evidence_id hoặc business_fact kèm dữ kiện người dùng. Criterion mà điều tra có giới hạn không thể xác định là NOT_DETERMINED kèm gap và search coverage đã trích dẫn (kết quả rule là INSUFFICIENT_EVIDENCE), không bao giờ đoán.",
    "open_human_request": "Chỉ hỏi fact thật sự còn thiếu có thể đổi kết quả sau khi tái sử dụng evidence/FactNeed; không yêu cầu duyệt rủi ro, không yêu cầu khách hàng phân loại, đánh giá hay xác nhận: tự quyết định từ dữ kiện có căn cứ. Gắn criterion/condition, các lần xác minh và tác động; native interrupt.",
    "report_human_fact_unresolvable": "Chỉ dùng khi evidence được chấp nhận chứng minh fact vĩnh viễn không thể thu thập, không phải chỉ vì chưa trả lời.",
    "request_finalization": "Chỉ gọi khi selected decisions hiện hành đầy đủ; API điều khiển lifecycle; selected audit không tự tạo full report.",
    "submit_final_report": "Chỉ FULL_RULE_SET ở FINALIZING; dùng decision đã chấp nhận và risk_basis theo finding hoặc null nếu thiếu căn cứ. API tự tính severity, không yêu cầu duyệt.",
    "list_assessment_skills": "Sau khảo sát, xem những phương pháp điều tra tùy chọn; tên skill không chứng minh chức năng tồn tại.",
    "load_assessment_skill": "Nạp một skill được phép khi phù hợp source và rule; skill không tạo nghĩa vụ, mở rộng scope hay chấp nhận evidence.",
}
GRAPH_CONTRACTS_VI: dict[str, str] = {
    "search_code_graph": "Tìm symbol/caller tiềm năng; graph có thể thiếu, cần kiểm bằng source đã pin.",
    "trace_call_path": "Khám phá đường gọi có thể có; xác minh thực sự reachable và có hiệu quả trong source.",
    "search_code_text": "Tìm kiếm hẹp bằng từ khóa cụ thể và `path` rõ ràng rồi đọc source thật; không có hit hoặc truncated không chứng minh vắng mặt.",
    "get_repository_architecture": "Xác định module/entrypoint để khảo sát, không xác nhận deployment hoặc tình trạng pháp lý.",
}


# Operational use instructions: identical tool identities and safety boundaries across
# locales. These are *usage* playbooks, not new legal norms or tool permissions.
TOOL_PLAYBOOKS_EN = {
    "cite_repository_document": "WHEN: a pinned original document coordinate supports a material claim. READ: exact PDF page or DOCX paragraph/table cell, not derived Markdown. NEXT: cite the returned evidence ID and independently verify actual operations when relevant. FAILURE: unavailable original, empty excerpt or integrity mismatch must remain a gap; policy text is not proof of execution.",
    "get_assessment_context": (
        "WHEN: first call when you hold no context, or when a tool reports a stale snapshot; not on every resume. "
        "READ: server pins, selected rules, accepted facts, open human blockers and decision revisions. "
        "NEXT: use the IDs it returns directly; fetch a rule only when you do not hold it. "
        "FAILURE: a stale snapshot is fetched again and the server rejects any wrong ID; never substitute checkpoint memory for API state."
    ),
    "get_assessment_rule": (
        "WHEN: Before investigating the selected rule. READ: criterion/condition IDs and inherited legal predicates. "
        "NEXT: read pinned operative legal source, then inspect relevant repository evidence. "
        "FAILURE: absent/unselected rule is not authority to invent a criterion."
    ),
    "read_legal_source": (
        "WHEN: source and legal effect must be established. READ: the pinned provision, actor, exception, "
        "transition, commencement and dependencies. NEXT: compare source against criterion. "
        "FAILURE: incomplete/repealed/draft source is not an effective legal duty without verification."
    ),
    "cite_repository_source": (
        "WHEN: bounded exact lines have been read in pinned snapshot. READ: path:start-end and observed behavior. "
        "NEXT: cite returned evidence ID, never fabricated IDs. "
        "FAILURE: README, unused code, search hits or a code index alone do not prove actual execution."
    ),
    "record_search_coverage": (
        "WHEN: recording bounded search/grep/graph coverage for a rule. "
        "READ: inspected entrypoints and direct source fallbacks; put scope caveats in the rule rationale. "
        "NEXT: OMIT source_evidence_ids completely (never pass SEARCH_COVERAGE IDs) and pass known_gaps=[] once "
        "your narrow search completes (even with 0 hits), then cite the returned evidenceId. "
        "FAILURE: zero hits or truncated results cannot establish global absence; pass source_evidence_ids ONLY when a "
        "verified REPOSITORY_SOURCE span settles a MET criterion without needing query coverage (caveat fields sent with it are ignored)."
    ),
    "submit_rule_decision": (
        "WHEN: either (1) APPLICABLE is supported — operative scope, qualifiers, complete pinned predicate (ALL/ANY and every materialConditionIndices entry), "
        "non-exempt exceptions and every applicable criterion have current supported evidence — or (2) NOT_APPLICABLE is supported — operative scope refutation, "
        "complete predicate refutation (decisively refuted ALL or all ANY alternatives refuted), or a covering established exception — with empty criteria ([]). "
        "READ: API-accepted facts, actual legal predicate, materialConditionIndices, source references and contrary evidence. "
        "NEXT: use these JSON field shapes and replace placeholders with current accepted IDs and actual findings. "
        "Use type CONFIRMED_FACT and id equal to factId when citing a confirmed fact. "
        # Explicitly require responseLanguage across nested rationale/gap fields because the EN system bundle
        # and EN repository code otherwise cause mixed-language applicability_basis narratives in UI output.
        "Write each finding once in the trusted responseLanguage (without mixing English and Vietnamese): the overall rationale is a short summary that points to the criteria instead of repeating them, each criterion rationale gives its conclusion and the decisive evidence IDs, and each applicability_basis rationale is one sentence in responseLanguage. After a rejection, resend only the fields that change; omitted fields keep your last rejected values and null or [] clears one. On INVALID_TOOL_ARGUMENTS, rebuild the rejected payload from the same rule and accepted references. "
        # Keep the fallback contract aligned with the registered gap routing even outside model middleware.
        "Reuse them directly for a shape-only correction. For NON_COMPLIANT, include risk_basis {impact, exposure}; exposure=HIGH requires a HUMAN_PROVIDED deployment fact in exposure.fact_ids, otherwise rate exposure MEDIUM or LOW. A criterion that bounded investigation could not settle, and that no plain customer fact would settle, is NOT_DETERMINED with a gap {kind NOT_OBSERVABLE|NOT_FOUND, source, missing_information, attempts} and the complete SEARCH_COVERAGE you cite; compliance then follows the criteria (any NOT_MET: NON_COMPLIANT; else any NOT_DETERMINED: INSUFFICIENT_EVIDENCE; else COMPLIANT). "
        "FAILURE: use open_human_request for answerable operations. Set gap.source to PINNED_LAW or REPOSITORY with NOT_FOUND, or INDEPENDENT_THIRD_PARTY with NOT_OBSERVABLE only beyond operator knowledge; an unestablished materialConditionIndices entry blocks APPLICABLE; silence or absence of evidence proves neither COMPLIANT nor NON_COMPLIANT, so abstain with NOT_DETERMINED instead of guessing."
    ),
    "open_human_request": (
        "WHEN: an unresolved decisive/material off-repository fact remains after evaluating the complete predicate (ALL/ANY, scope, qualifiers, materialConditionIndices, exceptions) and could change applicability or a required criterion; skip irrelevant branches. "
        "READ: related selected rule, why code could not answer, exact fact, owner and decision impact. "
        "NEXT: invoke native interrupt; resume on same pinned case revision. "
        "FAILURE: do not ask the human to make the legal verdict, classify the system or repeat an answered question; a rule with an OPEN request cannot be decided, so ask only what the customer can plausibly answer."
    ),
    "request_finalization": (
        "WHEN: accepted decisions cover the authorized scope with no unresolved material blockers. "
        "READ: API current coverage and request status. NEXT: API completion is authoritative. "
        "FAILURE: selected-only completion must not fabricate a full-rule-set report."
    ),
}
TOOL_PLAYBOOKS_VI = {
    "cite_repository_document": "KHI DÙNG: tọa độ tài liệu gốc đã pin hỗ trợ fact trọng yếu. ĐỌC: đúng trang PDF hoặc đoạn/ô bảng DOCX, không dùng Markdown dẫn xuất. TIẾP: trích evidence ID trả về và xác minh thực tế vận hành khi cần. LỖI: thiếu bản gốc, đoạn rỗng hoặc sai hash phải giữ gap; chính sách không chứng minh thực thi.",
    "get_assessment_context": (
        "KHI DÙNG: lần gọi đầu tiên khi chưa có context, hoặc khi tool báo snapshot cũ; không gọi lại ở mỗi lần resume. "
        "ĐỌC: pin từ server, các rule được chọn, fact đã chấp nhận, blocker và revision. "
        "TIẾP: dùng trực tiếp các ID trả về; chỉ lấy rule khi chưa có. "
        "LỖI: snapshot cũ thì lấy lại, server từ chối ID sai; không lấy checkpoint memory thay API."
    ),
    "get_assessment_rule": (
        "KHI DÙNG: trước khi điều tra rule được chọn. ĐỌC: ID criterion/condition và phạm vi pháp lý kế thừa. "
        "TIẾP: đọc nguồn luật pin trước khi xem code. "
        "LỖI: rule thiếu/không được chọn không cho phép tạo criterion mới."
    ),
    "read_legal_source": (
        "KHI DÙNG: cần xác minh hiệu lực và nghĩa vụ. ĐỌC: provision đã pin, actor, ngoại lệ, mốc thời gian "
        "và dependency. TIẾP: đối chiếu criterion theo nguồn. "
        "LỖI: văn bản thiếu/bị bãi bỏ/dự thảo không mặc định là nghĩa vụ đang áp dụng."
    ),
    "cite_repository_source": (
        "KHI DÙNG: đã thực sự đọc đúng dòng trong source snapshot. ĐỌC: path:start-end và hành vi quan sát. "
        "TIẾP: dùng evidence ID do tool trả về. "
        "LỖI: README, code không chạy, search hit hoặc code graph không tự chứng minh execution."
    ),
    "record_search_coverage": (
        "KHI DÙNG: ghi nhận phạm vi tìm kiếm search/grep/graph cho một rule. "
        "ĐỌC: entrypoint đã kiểm và direct source fallback; ghi giới hạn phạm vi vào rationale của rule. "
        "TIẾP: BỎ TRỐNG hoàn toàn source_evidence_ids (không truyền ID SEARCH_COVERAGE) và truyền known_gaps=[] "
        "sau khi tìm kiếm hẹp hoàn tất (kể cả 0 kết quả), rồi trích dẫn evidenceId trả về. "
        "LỖI: zero hit hoặc truncated không chứng minh vắng mặt toàn cục; chỉ truyền source_evidence_ids khi một đoạn "
        "REPOSITORY_SOURCE đã xác minh đủ để chốt MET mà không cần query coverage (các trường lưu ý gửi kèm sẽ bị bỏ qua)."
    ),
    "submit_rule_decision": (
        "KHI DÙNG: khi (1) APPLICABLE có căn cứ — scope, qualifier, toàn bộ biểu thức đã pin (ALL/ANY và mọi chỉ mục trong materialConditionIndices), ngoại lệ và mọi criterion applicable có chứng cứ hiện hành — hoặc (2) NOT_APPLICABLE có căn cứ — bác bỏ scope, bác bỏ toàn bộ biểu thức hoặc có ngoại lệ bao phủ — với criteria rỗng ([]). "
        "ĐỌC: accepted facts, phạm vi luật, materialConditionIndices, citation và phản chứng. "
        "TIẾP: dùng đúng cấu trúc JSON, thay placeholder bằng ID đã chấp nhận và kết luận thực tế. "
        "Khi dẫn dữ kiện đã xác nhận, dùng type CONFIRMED_FACT và id là factId. "
        # Explicitly require responseLanguage across nested rationale/gap fields because the EN system bundle
        # and EN repository code otherwise cause mixed-language applicability_basis narratives in UI output.
        "Mỗi phát hiện chỉ viết một lần bằng đúng responseLanguage (không trộn lẫn tiếng Anh và tiếng Việt): rationale chung là tóm tắt ngắn trỏ tới các criterion thay vì lặp lại chúng, rationale của mỗi criterion nêu kết luận và ID bằng chứng quyết định, rationale của mỗi applicability_basis là một câu bằng responseLanguage. Sau khi bị từ chối, chỉ gửi lại các trường cần đổi; trường bỏ trống giữ giá trị lần nộp bị từ chối trước, null hoặc [] để xóa một trường. Khi gặp INVALID_TOOL_ARGUMENTS, dựng lại payload bị từ chối từ đúng rule và nguồn tham chiếu đã chấp nhận. "
        # The Vietnamese playbook uses the same wire values and HITL boundary.
        "Dùng lại trực tiếp các dữ liệu này nếu chỉ sai cấu trúc. Với NON_COMPLIANT, truyền risk_basis {impact, exposure}; exposure=HIGH bắt buộc có fact deployment HUMAN_PROVIDED trong exposure.fact_ids, nếu chưa có hãy chọn MEDIUM hoặc LOW. Criterion mà điều tra có giới hạn không thể xác định và không dữ kiện nghiệp vụ thông thường nào giải quyết được là NOT_DETERMINED kèm gap {kind NOT_OBSERVABLE|NOT_FOUND, source, missing_information, attempts} và SEARCH_COVERAGE đầy đủ đã trích dẫn; compliance khi đó theo các criterion (có NOT_MET: NON_COMPLIANT; ngược lại có NOT_DETERMINED: INSUFFICIENT_EVIDENCE; ngược lại COMPLIANT). "
        "LỖI: dùng HITL qua open_human_request cho dữ kiện vận hành có thể trả lời. Đặt gap.source là PINNED_LAW hoặc REPOSITORY với NOT_FOUND, hoặc INDEPENDENT_THIRD_PARTY với NOT_OBSERVABLE khi ngoài khả năng biết của đơn vị vận hành; chỉ mục trong materialConditionIndices chưa ESTABLISHED sẽ chặn APPLICABLE; im lặng hoặc thiếu bằng chứng không chứng minh COMPLIANT hay NON_COMPLIANT, nên kết luận NOT_DETERMINED thay vì đoán."
    ),
    "open_human_request": (
        "KHI DÙNG: fact ngoài repository vẫn là dữ kiện quyết định/trọng yếu sau khi đánh giá toàn bộ biểu thức (ALL/ANY, scope, qualifier, materialConditionIndices, ngoại lệ) và có thể làm đổi applicability hoặc criterion; bỏ qua nhánh không ảnh hưởng. "
        "ĐỌC: selected rule, lý do code không trả lời, câu hỏi fact, owner và tác động. "
        "TIẾP: native interrupt, resume cùng case pin. "
        "LỖI: không hỏi người dùng phán quyết pháp lý, không yêu cầu họ phân loại hệ thống hoặc lặp câu đã được trả lời; rule còn request OPEN thì chưa thể ra quyết định."
    ),
    "request_finalization": (
        "KHI DÙNG: các decision trong phạm vi đã chấp nhận đủ, không còn blocker trọng yếu. "
        "ĐỌC: API coverage và request status. TIẾP: chỉ API xác nhận hoàn tất. "
        "LỖI: selected-only không được tự tạo báo cáo full-rule-set."
    ),
}


TOOL_PLAYBOOKS_EN.update({
    "get_pinned_rule_set": "WHEN: After get_assessment_context and on scope revision. READ: only authorized selected rules, page via nextOffset. NEXT: get_assessment_rule for one selected ID. FAILURE: missing pages cannot be silently treated as complete coverage.",
    "get_rule_decision": "WHEN: A prior rule is RESOLVED or a decision must be corrected. READ: latest accepted packet, revision, references and invalidation. NEXT: reuse if still current; reopen only material contradiction. FAILURE: old acceptance is not proof of semantic correctness.",
    "search_legal_source": "WHEN: A source term, exception or cross-reference needs resolution. READ: pinned results and effect metadata. NEXT: read_legal_source exact provision, not search snippet. FAILURE: empty search cannot establish absence of a legal condition.",
    "start_rule_investigation": "WHEN: Selected rule is pending/invalidated and requires evidence. READ: current state and original decision if any. NEXT: bounded source inspection with counterevidence. FAILURE: do not restart still-current accepted work.",
    "accept_case_fact": "WHEN: A narrow fact is directly supported. READ: authentic customer/source reference and exact claim extent. NEXT: bind it to affected rule predicates. FAILURE: README, code or speculation cannot establish deployment/legal identity.",
    "report_human_fact_unresolvable": "WHEN: Authenticated accepted evidence proves the fact can NEVER be obtained. READ: specific unresolved fact and permanent barrier. NEXT: submit supported unresolvable report. FAILURE: timeout/unanswered request is not permanent impossibility. NOTE: this blocks the assessment; continue independent work first.",
    "submit_final_report": "WHEN: FULL_RULE_SET is FINALIZING and all rules have current accepted decisions. READ: frozen accepted IDs, rule coverage and evidence. NEXT: submit exactly supported findings. FAILURE: SELECTED_RULES cannot publish a full report.",
    "list_assessment_skills": "WHEN: Reconnaissance identifies a bounded investigation problem. READ: methodology catalog only. NEXT: choose minimal relevant skill or none. FAILURE: listing a skill never proves a technology or duty.",
    "load_assessment_skill": "WHEN: Selected source evidence justifies one catalog skill. READ: allowed method and non-authority marker. NEXT: apply as investigation technique only. FAILURE: bad locale/name or unavailable skill means no fallback to fabricated instructions."
})
TOOL_PLAYBOOKS_VI.update({
    "get_pinned_rule_set": "KHI DÙNG: sau get_assessment_context và khi đổi scope. ĐỌC: chỉ các rule được chọn, phân trang đến nextOffset hết. TIẾP: get_assessment_rule cho một ID hợp lệ. LỖI: thiếu trang không được coi là đủ coverage.",
    "get_rule_decision": "KHI DÙNG: rule RESOLVED hoặc cần sửa decision. ĐỌC: packet, revision, reference, trạng thái mất hiệu lực. TIẾP: tái sử dụng nếu còn đúng; mở lại khi có phản chứng trọng yếu. LỖI: API từng nhận không chứng minh nghĩa đúng.",
    "search_legal_source": "KHI DÙNG: cần làm rõ định nghĩa, ngoại lệ, dẫn chiếu. ĐỌC: kết quả có pin và hiệu lực. TIẾP: read_legal_source vào điều khoản chính xác. LỖI: không tìm thấy không chứng minh điều kiện pháp lý vắng mặt.",
    "start_rule_investigation": "KHI DÙNG: rule được chọn còn PENDING hoặc INVALIDATED. ĐỌC: trạng thái và decision trước đó. TIẾP: đọc source theo phạm vi, tìm phản chứng. LỖI: không khởi động lại decision còn hiệu lực.",
    "accept_case_fact": "KHI DÙNG: có fact hẹp được chứng cứ thật hỗ trợ. ĐỌC: nguồn và giới hạn của fact. TIẾP: gắn vào predicate của từng rule liên quan. LỖI: README, code hay giả định không xác minh deployment hoặc pháp nhân.",
    "report_human_fact_unresolvable": "KHI DÙNG: accepted evidence chứng minh fact vĩnh viễn không thể có. ĐỌC: fact cụ thể và rào cản không thể khắc phục. TIẾP: ghi nhận lý do có nguồn. LỖI: chưa trả lời hoặc timeout không phải không thể thu thập. LƯU Ý: thao tác này chặn assessment; hoàn thành phần độc lập trước.",
    "submit_final_report": "KHI DÙNG: FULL_RULE_SET đang FINALIZING và quyết định đủ. ĐỌC: decision ID đã chấp nhận, coverage và evidence. TIẾP: chỉ báo cáo finding có chứng cứ. LỖI: SELECTED_RULES không được tạo full report.",
    "list_assessment_skills": "KHI DÙNG: đã khảo sát hệ thống và có bài toán điều tra cụ thể. ĐỌC: catalog phương pháp, không phải luật. TIẾP: chọn tối thiểu skill phù hợp hoặc không chọn. LỖI: skill tồn tại không chứng minh repo có công nghệ đó.",
    "load_assessment_skill": "KHI DÙNG: nguồn đã đọc xác nhận một phương pháp phù hợp. ĐỌC: skill được phép và ranh giới non-authoritative. TIẾP: áp dụng cho điều tra, không tạo duty. LỖI: tên/locale sai hay skill lỗi không cho phép tự bịa fallback."
})


TOOL_PLAYBOOKS_EN.update({
    "search_code_graph": "WHEN: Symbol or call-site discovery needs narrowing. READ: indexed candidate paths and graph coverage warnings. NEXT: inspect pinned source lines. FAILURE: missing graph nodes never prove absent behavior.",
    "trace_call_path": "WHEN: A reachable path matters to one selected criterion. READ: entrypoint, branches, side effects and coverage gaps. NEXT: verify exact implementation and negative paths. FAILURE: a possible indexed edge is not runtime proof.",
    "search_code_text": "WHEN: Search for bounded implementation clues. READ: pattern, paths, result limit and truncation. NEXT: inspect exact files and broaden only when justified. FAILURE: a zero-hit or truncated response is not universal absence.",
    "get_repository_architecture": "WHEN: First map input, effect and deployment boundary. READ: candidate entrypoints and excluded source. NEXT: trace actual code in pinned snapshot. FAILURE: architecture summary cannot establish operator practice."
})
TOOL_PLAYBOOKS_VI.update({
    "search_code_graph": "KHI DÙNG: cần khoanh vùng symbol hoặc caller. ĐỌC: path gợi ý và coverage gap của graph. TIẾP: kiểm chứng đúng dòng source pin. LỖI: graph không có node không chứng minh code không tồn tại.",
    "trace_call_path": "KHI DÙNG: cần chứng minh luồng liên quan criterion được chọn. ĐỌC: entrypoint, nhánh, side effect, coverage gap. TIẾP: kiểm nguồn và nhánh phản chứng. LỖI: cạnh index không phải bằng chứng runtime.",
    "search_code_text": "KHI DÙNG: tìm manh mối implementation có giới hạn. ĐỌC: pattern, paths, giới hạn và truncated. TIẾP: đọc file đúng, mở rộng khi có căn cứ. LỖI: zero hit hoặc truncated không chứng minh vắng mặt toàn cục.",
    "get_repository_architecture": "KHI DÙNG: lập bản đồ đầu vào, hậu quả và ranh giới vận hành. ĐỌC: entrypoints tiềm năng, nguồn bị loại trừ. TIẾP: truy đến implementation trong snapshot pin. LỖI: tóm tắt kiến trúc không chứng minh hành vi của operator."
})


def describe_tool(name: str, original: str, locale: str = "en") -> str:
    """Business purpose:
    Append bounded authority guidance to a known Assessment or source-search tool.

    Business rules:
    - Preserve the original tool schema, name, permissions and server authority.

    Execution flow:
    1. Look up static guidance and combine it with the original description.
    2. Include the schema-checked decision example for the decision tool.

    Failure cases:
    - Unregistered tools retain their original descriptions without new assumptions.

    Side effects:
    - Pure description construction; no tool invocation or domain mutation.
    """
    normalized = resolve_response_language(locale)
    if normalized == "vi":
        guidance = CONTRACTS_VI.get(name) or GRAPH_CONTRACTS_VI.get(name)
    else:
        guidance = CONTRACTS.get(name) or GRAPH_CONTRACTS.get(name)
    playbook = (TOOL_PLAYBOOKS_VI if normalized == "vi" else TOOL_PLAYBOOKS_EN).get(name)
    contract = ("\n\nASSESSMENT TOOL CONTRACT: " + guidance) if guidance else ""
    method = ("\nTOOL WORKFLOW (non-normative): " + playbook) if playbook else ""
    # The shared example keeps the legacy guide aligned with the registered Root tool.
    example = "\n" + DECISION_ARGUMENTS_EXAMPLE if name == "submit_rule_decision" else ""
    return original.strip() + contract + method + example
