Technical Design & Implementation Specification
# LCSP — Assessment Agent Architecture Upgrade

## Autonomous Recursive Hierarchical Multi-Agent Orchestration

| Metadata | Value |
|---|---|
| Project | LCSP |
| Component | Assessment Root & Repository Researcher |
| Document type | Technical Design & Implementation Specification |
| Version | 1.3 |
| Status | Proposed |
| Target environment | Production |
| Baseline | develop — a4a2056 |
| Priority | P0 |

## Quyết định thiết kế (2026-12-08, v1.2)

Delegation theo mô hình blocking của `task()` trong DeepAgents: agent cha chờ đến khi agent con trả kết quả, và chỉ tiếp tục khi cả batch hoàn thành.

Vì native `task` chỉ nhận `description` và `subagent_type`, LCSP dùng tool riêng, vẫn tên `task`, vẫn blocking, nhận thêm `quota`. Tool này chỉ thay schema và kiểm tra quota; execution vẫn là subgraph của LangGraph, không phải workflow engine mới.

Ngoài phạm vi vì không thực hiện được trên `task()` blocking:

- Theo dõi trạng thái hoặc lấy findings của agent con khi đang chạy.
- Agent cha chủ động hủy một agent con đang chạy.
- Xin bổ sung quota giữa chừng.
- Progressive aggregation.

Đánh đổi: không thể dừng sớm một nhánh khi đã đủ bằng chứng; một agent con chậm làm cả batch phải chờ; quota chưa dùng trong nhánh đang chạy không chuyển được sang nhánh khác.

Các điểm này khác với yêu cầu của Jira LCSP-442 và cần được ticket owner đồng ý trước khi review theo acceptance criteria.

---

# 1. Overview

Nâng cấp Assessment Agent hiện tại thành hệ thống Multi-Agent có khả năng tự tổ chức, tự phân rã nhiệm vụ, tự sinh agent cấp dưới và điều phối quá trình nghiên cứu repository theo cấu trúc phân cấp đệ quy.

Assessment Root phải có khả năng tự quyết định chiến lược đánh giá phù hợp với từng repository, Assessment Rule, phạm vi pháp lý, độ phức tạp của source code và bằng chứng đã thu thập.

Hệ thống không sử dụng số lượng Researcher cố định hoặc cấu trúc phân cấp được định nghĩa trước.

Mục tiêu là chuyển từ kiến trúc Flat Multi-Agent sang Autonomous Recursive Hierarchical Multi-Agent Architecture, đồng thời cải thiện tốc độ phản hồi, khả năng mở rộng, chất lượng điều tra và hiệu quả sử dụng tài nguyên.

# 2. Current Architecture

## 2.1. Hiện trạng

Assessment Root hiện sử dụng DeepAgents và LangGraph để thực hiện quá trình đánh giá.

Repository Researcher được triển khai dưới dạng native subagent, nhận nhiệm vụ từ Assessment Root thông qua `task()`.

Các Researcher sử dụng Codebase Memory Graph để nghiên cứu repository đã được pin theo commit SHA, kết hợp graph traversal, source code search và direct source reading.

Assessment Root chịu trách nhiệm xác thực evidence, applicability, compliance, human intervention, risk assessment và finalization.

## 2.2. Hạn chế hiện tại

- Giới hạn cứng tối đa 4 Researcher song song.
- Kiến trúc delegation chủ yếu có một tầng.
- Researcher chưa được cấp quyền sinh Researcher cấp dưới.
- Assessment Root trực tiếp quản lý các nhiệm vụ nghiên cứu.
- Chưa có cơ chế phân bổ quota đệ quy giữa các agent.
- Chưa có global researcher allocation cho toàn bộ cây agent.
- Các nhiệm vụ nghiên cứu có khả năng trùng lặp.
- Root có thể trở thành bottleneck khi tổng hợp và xác minh kết quả.
- Chưa xác minh được hiệu quả mở rộng khi tăng số lượng Researcher trên production.

## 2.3. Source code baseline

Repository: https://github.com/khov4nfs/LCSP

Branch: `develop`

Commit: `a4a2056f74cf8667b806606f3fe76e8af6989cc7`

Các giới hạn hiện tại được xác định tại:

| File | Vị trí | Hiện trạng |
|---|---|---|
| `deepagents/assessment_root/agent.py` | Line 40 | `MAX_PARALLEL_RESEARCHERS = 4` |
| `deepagents/assessment_root/agent.py` | Line 65 | Task description giới hạn 4 Researcher |
| `deepagents/assessment_root/agent.py` | Lines 233–240 | Runtime validation giới hạn task |
| `deepagents/assessment_root/agent.py` | Lines 585–603 | Subagent registration và max concurrency |
| `deepagents/assessment_root/instructions.md` | Line 355 | Giới hạn delegation trong instructions |
| `deepagents/assessment_root/instructions.vi.md` | Line 122 | Giới hạn delegation trong instructions |
| `deepagents/assessment_root/researcher.py` | Lines 85–105 | Isolated Researcher chưa có recursive delegation |

# 3. Target Architecture

## 3.1. Autonomous Assessment Root

Assessment Root là agent có thẩm quyền cao nhất trong assessment.

Assessment Root tự quyết định:

- Chiến lược assessment.
- Phạm vi và thứ tự điều tra.
- Phân rã Assessment Rules thành các câu hỏi kỹ thuật.
- Có cần sử dụng Researcher hay không.
- Số lượng Researcher cần sinh.
- Cấu trúc cây Researcher.
- Quota được phân bổ cho từng nhánh.
- Nhiệm vụ và quyền delegation của từng agent.
- Điều kiện hoàn thành nhiệm vụ.
- Việc phân bổ lại quota giữa các batch.
- Việc không tiếp tục sinh các nhiệm vụ không còn cần thiết.
- Việc tổng hợp và xác minh evidence.
- Applicability, compliance và risk assessment.
- Khi nào cần Human-in-the-loop.
- Khi nào assessment đủ điều kiện finalization.

Không yêu cầu Admin hoặc Customer quyết định số lượng Researcher, cấu trúc cây hoặc chiến lược phân bổ nhiệm vụ.

## 3.2. Dynamic Researcher Role

Không định nghĩa Lead Researcher và Researcher thành hai loại agent cố định.

Mỗi Repository Researcher có khả năng:

- Tự điều tra source code.
- Tự lập kế hoạch thực hiện nhiệm vụ.
- Tự đánh giá độ phức tạp.
- Xác định các nhiệm vụ độc lập có thể song song hóa.
- Sinh Researcher cấp dưới nếu được trao quyền.
- Phân bổ quota cho các agent con.
- Tổng hợp kết quả từ agent con.
- Trả về `UNRESOLVED` khi quota được cấp không đủ, để agent cha quyết định sinh tiếp.

Một Researcher trở thành Lead Researcher khi nó thực hiện delegation.

Vai trò Lead được hình thành động trong runtime, không phải được hardcode từ trước.

## 3.3. Recursive Agent Hierarchy

Cho phép cấu trúc agent nhiều tầng.

Ví dụ:

- Assessment Root
  - Lead Researcher A
    - Lead Researcher A.1
      - Researcher A.1.1
      - Researcher A.1.2
    - Researcher A.2
  - Lead Researcher B
    - Researcher B.1
    - Researcher B.2
    - Lead Researcher B.3
      - Researcher B.3.1
      - Researcher B.3.2
  - Researcher C

Không cố định số lượng Lead Researcher.

Không cố định số lượng Researcher tại từng tầng.

Không cố định cấu trúc hoặc nhiệm vụ của từng nhánh.

Không đặt giới hạn nghiệp vụ riêng về độ sâu cây. Runtime vẫn phải bảo đảm giới hạn thực thi, quota, budget và khả năng kết thúc.

# 4. Agent Decision Authority

## 4.1. Agent-owned Decisions

Mọi quyết định về chiến lược nghiên cứu và phân rã nhiệm vụ phải do Agent thực hiện.

Không sử dụng deterministic business logic để quyết định:

- Repository có bao nhiêu file thì sinh bao nhiêu agent.
- Mỗi Assessment Rule phải có một Researcher.
- Mỗi Lead phải sinh số lượng agent cố định.
- Assessment Root phải luôn sử dụng Multi-Agent.
- Mỗi agent phải sử dụng hết quota được cấp.

Agent phải tự suy luận dựa trên nhiệm vụ, bằng chứng, dependency, khả năng song song hóa, chi phí và thời gian dự kiến.

## 4.2. Delegated Authority

Assessment Root có quyền quyết định và kiểm soát toàn bộ chiến lược assessment.

Lead Researcher có quyền tự điều phối cây con trong phạm vi được Assessment Root hoặc agent cha trao quyền.

Researcher không cần quay lại hỏi Assessment Root mỗi lần muốn sinh agent con nếu vẫn còn quota và quyền delegation.

Khi cần vượt phạm vi hoặc quota được cấp, Researcher phải kết thúc và ghi phần còn thiếu vào `UNRESOLVED`; agent cha quyết định có sinh nhiệm vụ mới hay không.

Chỉ Assessment Root có quyền phân bổ lại quota giữa các nhánh trực tiếp của mình.

## 4.3. Runtime Governance

Runtime không quyết định thay Agent về nghiệp vụ hoặc chiến lược nghiên cứu.

Runtime chịu trách nhiệm:

- Xác thực quyền delegation.
- Kiểm tra quota.
- Kiểm soát resource capacity.
- Kiểm soát model invocation admission.
- Kiểm soát token budget.
- Bảo vệ repository scope.
- Kiểm soát cancellation.
- Bảo đảm checkpoint và recovery.
- Ngăn deadlock và recursive execution không kết thúc.
- Ngăn agent tự nâng quyền.
- Bảo đảm isolation giữa các assessment.

Runtime có thể từ chối hoặc hoãn execution không hợp lệ, nhưng không tự lựa chọn nhiệm vụ nghiên cứu thay Agent.

# 5. Researcher Allocation and Quota Management

## 5.1. Global Assessment Quota

Thiết lập:

`MAX_RESEARCHERS_PER_ASSESSMENT = 20`

Giới hạn 20 áp dụng cho toàn bộ cây Researcher của mỗi assessment, bao gồm:

- Lead Researcher.
- Researcher trực tiếp của Root.
- Researcher cấp dưới.
- Researcher tại mọi tầng đệ quy.
- Researcher đang chờ agent con hoàn thành.
- Researcher đã được cấp phát nhưng chưa kết thúc execution.

Assessment Root không tính vào giới hạn 20 Researcher.

Đây là giới hạn số Researcher đồng thời tồn tại trong cây execution, không phải giới hạn tổng số nhiệm vụ nghiên cứu được phép thực hiện trong toàn bộ assessment.

Researcher đã hoàn thành, thất bại hoặc bị hủy chỉ được giải phóng quota sau khi runtime xác nhận execution đã kết thúc an toàn.

## 5.2. Recursive Quota Allocation

Assessment Root có thể phân bổ quota cho từng nhánh.

Ví dụ:

| Agent | Subtree quota |
|---|---:|
| Lead Researcher A | 8 |
| Lead Researcher B | 7 |
| Researcher C | 1 |
| Unallocated quota | 4 |
| Total | 20 |

Subtree quota bao gồm chính agent được cấp quota và toàn bộ hậu duệ của agent đó.

Nếu Lead Researcher A được cấp quota 8, tổng quota được cấp cho các agent con trực tiếp không được vượt quá 7.

Quota không được tạo mới khi delegation. Quota chỉ được chuyển giao từ agent cha xuống agent con.

## 5.3. Dynamic Quota Redistribution

Agent có thể:

- Sử dụng toàn bộ hoặc một phần quota.
- Giữ lại quota chưa sử dụng.
- Phân bổ quota cho nhiều nhánh con.
- Phân bổ lại quota đã được giải phóng ở batch tiếp theo.

Quota của agent con được giải phóng khi lời gọi `task()` của nó kết thúc (thành công hoặc lỗi).

Mọi allocation phải được runtime kiểm tra atomically để tránh race condition, double allocation và vượt global limit.

Cơ chế đề xuất (chưa triển khai):

- Mỗi lời gọi là `task(description, quota)`.
- Mỗi agent cha giữ một counter có lock: tổng quota các agent con đang chạy không vượt quota của nó trừ 1; với Root không vượt 20.
- Không cần quota ledger trong database. Lineage vẫn phải được persist cho monitoring và resume.
- Giả định cần xác nhận: toàn bộ cây của một assessment chạy trong một process.

## 5.4. Resource Admission

Phân biệt ba loại giới hạn:

1. Agent Allocation Quota: tối đa 20 Researcher trên mỗi assessment.
2. Execution Capacity: số lượng model invocation và tool execution có thể hoạt động đồng thời.
3. Financial Admission: ngân sách token và chi phí thực tế được phép sử dụng.

Quota 20 không đồng nghĩa hệ thống bắt buộc chạy đồng thời 20 model requests.

`max_concurrency` của LangGraph áp dụng riêng cho mỗi graph run, nên không giới hạn được toàn cây (đã kiểm chứng bằng probe test: đặt 3 nhưng có hơn 3 leaf tool chạy đồng thời). Model invocation permit chỉ được giữ trong lúc gọi model, để agent cha đang chờ không giữ permit.

Cần kiểm tra: ở bounded budget mode, mỗi attempt reserve chi phí worst-case (`middleware/paid_admission.py`), nên nhiều Researcher song song có thể bị từ chối vì budget. Chưa xác minh billing production có cùng hành vi hay không.

Runtime phải áp dụng backpressure dựa trên:

- CPU pressure.
- RAM và cgroup headroom.
- Disk và I/O pressure.
- Provider concurrency.
- RPM và TPM.
- Token budget.
- Database connection capacity.
- Global assessment workload.

Tận dụng Adaptive Root Capacity và paid admission hiện tại thay vì tạo thêm hệ thống admission độc lập.

# 6. Dynamic Task Decomposition

## 6.1. Agent-driven Planning

Assessment Root phân tích Assessment Rules và xác định các câu hỏi kỹ thuật cần điều tra.

Mỗi nhiệm vụ phải có:

- Objective.
- Investigation scope.
- Relevant rule hoặc criterion.
- Expected evidence.
- Competing hypotheses.
- Counterevidence requirements.
- Dependencies.
- Delegation authority.
- Subtree quota.

Lead Researcher có quyền tiếp tục phân rã nhiệm vụ thành các nhiệm vụ nhỏ hơn nếu điều này mang lại hiệu quả.

## 6.2. Task Dependency Graph

Các nhiệm vụ phải được biểu diễn theo dependency thay vì một danh sách tuần tự cố định.

Agent cần phân biệt:

- Independent tasks.
- Dependent tasks.
- Shared investigations.
- Blocking investigations.
- Optional investigations.
- Completed investigations.
- Redundant investigations.

Nhiệm vụ độc lập có thể thực hiện song song.

Nhiệm vụ phụ thuộc chỉ bắt đầu khi các prerequisite cần thiết đã sẵn sàng.

Không bắt buộc mỗi Assessment Rule tương ứng với một Researcher.

Một nhiệm vụ điều tra có thể phục vụ nhiều Assessment Rules hoặc criteria.

## 6.3. Adaptive Delegation

Agent chỉ sinh thêm Researcher nếu delegation có khả năng mang lại giá trị.

Agent cần tự xem xét:

- Độ phức tạp của nhiệm vụ.
- Số lượng thành phần độc lập.
- Phạm vi repository.
- Call graph complexity.
- Bằng chứng đã có.
- Khả năng tái sử dụng investigation.
- Chi phí inference.
- Delegation overhead.
- Quota khả dụng.
- Critical path của nhiệm vụ.

Nếu tự xử lý nhanh hơn, Agent không cần sinh agent con.

# 7. Researcher Execution Contract

Mỗi Researcher phải nhận delegation contract được runtime xác thực.

Các trường đề xuất:

| Field | Description |
|---|---|
| `assessmentId` | Assessment sở hữu execution |
| `agentId` | Định danh agent |
| `rootAgentId` | Assessment Root |
| `parentAgentId` | Agent cha trực tiếp |
| `taskId` | Định danh nhiệm vụ |
| `objective` | Mục tiêu điều tra |
| `sourceScope` | Phạm vi source được phép |
| `investigationGoals` | Mục tiêu kỹ thuật |
| `counterevidenceGoals` | Yêu cầu phản chứng |
| `subtreeQuota` | Quota của toàn bộ cây con |
| `canDelegate` | Quyền sinh agent con |
| `repositorySetDigest` | Repository identity |
| `legalSourceVersionId` | Legal source pin |
| `executionRevision` | Phiên bản execution |

Các trường identity, quota và permissions phải do runtime xác lập hoặc xác thực.

Không tin trực tiếp identity hoặc quyền hạn do LLM tự cung cấp.

# 8. Researcher Tools

## 8.1. Existing Graph Tools

Tiếp tục sử dụng Codebase Memory Graph hiện tại:

- `search_code_graph`
- `trace_call_path`
- `search_code_text`
- `get_repository_architecture`

Tiếp tục sử dụng filesystem tools:

- `ls`
- `glob`
- `grep`
- `read_file`

Không chuyển repository investigation sang Vector RAG đơn thuần.

Codebase Graph là công cụ điều tra; source code thực tế vẫn là nguồn xác minh kỹ thuật.

## 8.2. Recursive Delegation Capabilities

Chỉ có một capability delegation: `task(description, quota)`, là tool riêng của LCSP. Spawn, cấp quota, thu kết quả và giải phóng quota đều nằm trong lời gọi này.

Yêu cầu đối với tool:

- Giữ tên `task`, để các kiểm tra hiện có dựa trên tên này tiếp tục áp dụng.
- Giữ các hành vi của native `task` cần thiết: context isolation, chỉ trả kết quả cuối của agent con, checkpoint theo subgraph.
- `quota` do agent đề xuất, runtime xác thực; identity và quyền không lấy từ tham số của LLM.
- Gọi lại chính Researcher theo kiểu lazy để độ sâu không bị cố định.

Đã kiểm chứng bằng probe test với scripted model (`deepagents/tests/test_native_recursive_task_preparation.py`), trên native `task`:

- Đệ quy đến độ sâu 3 bằng subagent tự tham chiếu lazy.
- Không deadlock ở `max_concurrency=1`.
- Interrupt ở agent cháu rồi resume không gọi lại các model turn đã xong (chỉ với in-memory checkpointer).

Chưa kiểm chứng: tool riêng có `quota`, Postgres checkpointer, production middleware và billing. Probe test phải được chạy lại trên tool riêng.

Không tạo custom workflow engine độc lập.

# 9. Shared Investigation Workspace

Toàn bộ agent trong cùng assessment phải có khả năng tái sử dụng investigation context.

Workspace cần hỗ trợ:

- Graph search results.
- Call paths.
- Source file references.
- Source line ranges.
- Candidate findings.
- Verified evidence references.
- Counterevidence.
- Search coverage.
- Unresolved technical questions.
- Completed investigation tasks.
- Task dependencies.
- Agent execution lineage.

Candidate findings và verified evidence phải được phân biệt rõ.

Researcher có thể tạo candidate findings nhưng không được tự nâng chúng thành accepted evidence hoặc accepted facts.

Assessment Root tiếp tục sở hữu quyền xác thực và chấp nhận bằng chứng.

## 9.1. Investigation Deduplication

Trước khi sinh nhiệm vụ mới, Agent có thể kiểm tra workspace để xác định:

- Nhiệm vụ đã hoàn thành.
- Nhiệm vụ đang thực hiện.
- Nhiệm vụ tương đương.
- Evidence có thể tái sử dụng.
- Call path đã được nghiên cứu.
- Giả thuyết đã bị bác bỏ.

Runtime có thể ngăn thực thi trùng một task identity, nhưng quyết định về việc điều tra bổ sung thuộc về Agent.

## 9.2. Context Isolation

Investigation context phải được giới hạn theo:

- Tenant.
- Assessment.
- Repository snapshot.
- Repository set digest.
- Commit SHA.
- Source scope.
- Graph index version.
- Legal source version.

Không chia sẻ source code, evidence hoặc investigation context giữa các Customer khi chưa có cơ chế authorization phù hợp.

# 10. Hierarchical Result Aggregation

Áp dụng cơ chế tổng hợp kết quả theo từng tầng.

Researcher trả candidate findings cho agent cha.

Lead Researcher tổng hợp kết quả từ các agent con và thực hiện:

- Deduplication.
- Dependency reconciliation.
- Counterevidence preservation.
- Conflict identification.
- Search gap identification.
- Source pointer consolidation.
- Identification of unresolved technical facts.

Assessment Root nhận structured findings đã được tổng hợp thay vì toàn bộ conversation của từng Researcher.

Report contract hiện tại tiếp tục được duy trì và mở rộng khi cần:

- QUESTION
- FINDINGS
- COUNTEREVIDENCE
- COVERAGE
- UNRESOLVED

Không cho phép Lead Researcher loại bỏ phản chứng hoặc thay đổi ý nghĩa evidence để tạo kết luận nhất quán giả tạo.

Assessment Root phải xác minh source range và evidence trọng yếu trước khi đưa ra quyết định.

# 11. Response Time Optimization

## 11.1. Adaptive Parallelism

Cho phép từ 0 đến 20 Researcher trên mỗi assessment.

Số lượng Researcher do Agent quyết định theo workload.

Không yêu cầu sử dụng hết quota.

Runtime thực thi theo capacity khả dụng và giải phóng execution permit khi nhiệm vụ không còn hoạt động.

## 11.2. Batch Tool Execution

Nghiên cứu bổ sung các batch tools:

- `read_source_ranges_batch`
- `search_code_graph_batch`
- `trace_call_paths_batch`
- `retrieve_legal_context_batch`
- `verify_source_evidence_batch`

Mục tiêu là giảm số vòng model inference và các lần gọi tool lặp lại.

Các batch tools phải bảo toàn source provenance, authorization, repository pins và error semantics.

## 11.3. Graph-first Investigation

Tiếp tục sử dụng Codebase Memory Graph để:

- Xác định entrypoints.
- Xác định function và class.
- Truy vết caller và callee.
- Xác định execution path.
- Xác định data flow liên quan.
- Khoanh vùng source cần đọc.

Chỉ thực hiện direct source reading tại các vị trí cần xác minh hoặc khi graph search không đủ.

Không coi graph miss là bằng chứng chức năng không tồn tại.

## 11.4. Shared Repository Infrastructure

Toàn bộ Researcher trong cùng assessment sử dụng chung:

- Repository snapshot.
- Repository sandbox.
- Codebase Memory Graph.
- Retrieval index.
- Read-only source view.

Không clone repository hoặc rebuild graph cho mỗi Researcher.

Không tạo Docker container riêng cho mỗi Researcher nếu không có yêu cầu isolation bổ sung.

## 11.5. Batch Sizing

Progressive execution nằm ngoài phạm vi (xem Quyết định thiết kế).

Vì agent cha chờ cả batch, instructions của Root và Researcher phải ưu tiên nhiệm vụ nhỏ, hẹp và nhiều batch ngắn thay vì một batch lớn. Agent dừng sớm bằng cách không sinh batch tiếp theo khi đã đủ bằng chứng.

## 11.6. Context and Token Optimization

Tiếp tục phát triển working-context policy hiện tại.

Áp dụng:

- Task-specific context.
- Prompt caching nếu provider hỗ trợ.
- Context deduplication.
- Evidence pointers.
- Structured researcher output.
- Bounded graph expansion.
- Adaptive summarization.
- Early termination.

Không loại bỏ legal qualifiers, exceptions, provenance hoặc counterevidence nhằm giảm token.

## 11.7. Root Tool Concurrency

Rà soát Root tool serialization hiện tại.

Cho phép các read-only tools đã được xác minh an toàn thực hiện song song hoặc batch.

Các thao tác làm thay đổi accepted evidence, facts, decisions, HITL và lifecycle tiếp tục sử dụng governed transactions.

Không loại bỏ Root lock hàng loạt khi chưa xác minh shared state và concurrency safety.

# 12. Legal Graph and Codebase Graph Integration

Tiếp tục duy trì hai graph riêng biệt:

## Legal Knowledge Graph

- PostgreSQL.
- ChromaDB.
- Legal Documents.
- Legal provisions.
- Legal relationships.
- Legal effect.
- Legal Requirements.
- Assessment Rules.

## Codebase Memory Graph

- Repository snapshots.
- Functions.
- Classes.
- Routes.
- Call paths.
- Source code relationships.

Assessment Root kết hợp thông tin từ hai graph để xây dựng investigation objectives.

Researcher được cung cấp các technical investigation goals cần thiết, không bắt buộc nhận toàn bộ legal context.

Việc giải thích nghĩa vụ pháp lý và quyết định compliance vẫn thuộc Assessment Root.

Không bắt buộc Neo4j hoặc một graph database mới.

# 13. Runtime Lifecycle and Reliability

## 13.1. Agent Execution Lifecycle

Hỗ trợ các trạng thái logic:

- `QUEUED`
- `RUNNING`
- `WAITING_FOR_CHILDREN`
- `COMPLETED`
- `FAILED`
- `CANCELLED`
- `PAUSED`

Mỗi execution phải có parent-child lineage và task identity.

Không tạo execution trùng khi retry hoặc resume.

## 13.2. Deadlock Prevention

Khi Lead Researcher chờ agent con:

- Lead vẫn thuộc allocation quota.
- Lead không giữ model invocation permit không cần thiết.
- Lead không giữ lock ngăn agent con thực hiện nhiệm vụ.
- Lead không được tạo nhiệm vụ vượt subtree quota.

Phân biệt allocation quota với execution permit.

Không dùng một semaphore duy nhất cho toàn bộ recursive agent lifecycle theo cách có thể tạo circular waiting.

## 13.3. Pause, Resume and Cancellation

Khi assessment bị pause, stop hoặc hủy:

- Truyền trạng thái đến toàn bộ agent tree.
- Ngăn cấp phát agent mới.
- Ngăn model invocation mới không được phép.
- Xử lý các invocation đang chạy theo runtime policy hiện tại.
- Persist execution state.
- Bảo toàn task identity và billing reconciliation.

Pause và stop toàn bộ assessment vẫn trong phạm vi (khác với việc agent cha hủy một agent con). Cần test trên cây nhiều tầng.

Hiện trạng (đọc mã, chưa chạy thử): chỉ Root có `RootRuntimeControl`, nên Researcher không kiểm tra Stop và Stop chỉ có hiệu lực sau khi cả batch trả về. Researcher ở mọi tầng phải kiểm tra Stop tại model boundary trước khi bật đệ quy.

Khi resume, tái sử dụng kết quả đã hoàn thành và chỉ tiếp tục các task còn hợp lệ.

Không tự động sinh lại toàn bộ cây agent.

## 13.4. Failure Isolation

Failure của một Researcher không mặc định làm toàn bộ assessment thất bại.

Agent cha có thể quyết định:

- Retry trong phạm vi được phép.
- Thay đổi chiến lược điều tra.
- Thu hẹp nhiệm vụ.
- Tự điều tra.
- Sinh Researcher thay thế.
- Ghi nhận khoảng trống chưa xác minh.

Không sử dụng fallback để tạo evidence hoặc kết luận giả.

# 14. Assessment Decision Authority

Assessment Root tiếp tục là chủ thể duy nhất có quyền:

- Chấp nhận evidence.
- Chấp nhận case facts.
- Quyết định applicability.
- Quyết định compliance.
- Thực hiện HITL.
- Thực hiện statutory risk assessment.
- Xác định finding severity.
- Gửi final report.
- Yêu cầu finalization.

Mọi Researcher, kể cả Lead Researcher ở bất kỳ tầng nào, chỉ có quyền thực hiện technical investigation và trả candidate findings.

Không cho phép inherited tools vô tình cấp quyền quyết định pháp lý cho nested Researcher.

# 15. Harness and Instructions Update

Cập nhật toàn bộ Harness liên quan đến Assessment Agent.

## 15.1. Instructions

Loại bỏ các giới hạn cứng mô tả tối đa bốn Researcher.

Thay thế bằng instructions về:

- Autonomous task planning.
- Dynamic researcher allocation.
- Recursive delegation.
- Quota inheritance.
- Delegation authority.
- Task dependencies.
- Early stopping.
- Narrow tasks và batch ngắn.
- Shared investigation context.
- Counterevidence preservation.

Đồng bộ instructions tiếng Anh và tiếng Việt.

## 15.2. Skills

Đề xuất bổ sung hoặc mở rộng các skill:

- Adaptive Task Decomposition.
- Recursive Research Delegation.
- Researcher Quota Management.
- Graph-first Investigation.
- Investigation Deduplication.
- Hierarchical Evidence Aggregation.
- Critical Path Optimization.
- Counterevidence Investigation.

Skills chỉ hướng dẫn phương pháp thực hiện, không có quyền thay đổi runtime governance.

## 15.3. Harness²

Sử dụng Propose–Probe–Compose để nghiên cứu và tối ưu:

- Delegation strategy.
- Task granularity.
- Hierarchy depth.
- Context allocation.
- Retrieval strategy.
- Researcher instructions.
- Tool descriptions.
- Result aggregation.
- Early stopping behavior.

Mọi thay đổi Harness phải qua evaluation và không được làm suy yếu evidence authority, billing admission hoặc tenant isolation.

# 16. Observability and Monitoring

Mở rộng Admin Workflow Monitoring để hiển thị cấu trúc agent tree trong thời gian thực.

Các thông tin cần hỗ trợ:

- Assessment Root.
- Researcher hierarchy.
- Parent-child relationship.
- Task objective.
- Agent role.
- Execution status.
- Allocated quota.
- Remaining quota.
- Active Researcher count.
- Waiting Researcher count.
- Model invocation count.
- Tool invocation count.
- Token usage.
- Task duration.
- Queue waiting time.
- Graph retrieval latency.
- Evidence verification latency.
- Failure và cancellation reason.

UI phải có khả năng mở rộng và thu gọn từng nhánh.

Sử dụng execution lineage thực tế từ backend, không mô phỏng agent activity bằng dữ liệu giả.

# 17. Implementation Scope

| Component | Required changes |
|---|---|
| `assessment_root/agent.py` | Dynamic orchestration, recursive delegation và loại bỏ hardcoded limit 4 |
| `assessment_root/researcher.py` | Recursive Researcher capability |
| `assessment_root/runner.py` | Nested execution lineage và recovery |
| `assessment_root/runtime_control.py` | Cascade pause, resume và cancellation |
| `assessment_root/instructions.md` | Autonomous hierarchy instructions |
| `assessment_root/instructions.vi.md` | Autonomous hierarchy instructions |
| `assessment_root/researcher.en.md` | Recursive delegation instructions |
| `assessment_root/researcher.vi.md` | Recursive delegation instructions |
| `assessment_root/skills.py` | Skills cho dynamic orchestration |
| `assessment_root/tools.py` | Shared context và batch capabilities |
| `middleware/paid_admission.py` | Bảo đảm nested model admission |
| `middleware/working_context_policy.py` | Context optimization |
| `orchestration/workflow_monitor.py` | Agent tree observability |
| `tools/common/capabilities/agent_runtime/root_capacity.py` | Researcher resource measurements |
| API capacity services | Global researcher admission và quota authority |
| API persistence | Durable task identity và quota allocation |
| Web workflow monitoring | Nested agent tree |
| `deepagents/evals/` | Recursive orchestration benchmark |

Tên module mới và database migration phải được xác định sau khi đối chiếu kiến trúc hiện tại.

Không tạo duplicate authority hoặc thay thế các infrastructure component đang hoạt động nếu không cần thiết.

# 18. Evaluation and Benchmark

## 18.1. Benchmark Configurations

| Configuration | Description |
|---|---|
| A | Assessment Root only |
| B | Flat Multi-Agent, maximum 4 |
| C | Flat Multi-Agent, maximum 20 |
| D | Hierarchical Multi-Agent |
| E | Recursive Multi-Agent, maximum 20 |
| F | Adaptive Recursive Multi-Agent, shared context và batch tools |

Sử dụng cùng repository snapshots, Assessment Rules, model configuration và evaluation criteria để bảo đảm khả năng so sánh.

## 18.2. Performance Metrics

- Time to First Meaningful Response.
- End-to-end Assessment Latency.
- Critical Path Duration.
- Agent Planning Latency.
- Researcher Execution Duration.
- Delegation Overhead.
- Model Invocation Count.
- Tool Invocation Count.
- Duplicate Investigation Rate.
- Cache Hit Rate.
- Evidence Verification Latency.
- Context Compaction Frequency.
- Input and Output Tokens.
- Provider Rate Limit.
- CPU and RAM Usage.

## 18.3. Quality Metrics

- Applicability Accuracy.
- Compliance Decision Accuracy.
- Evidence Precision.
- Evidence Recall.
- Counterevidence Recall.
- Legal Citation Accuracy.
- False Violation Rate.
- False Compliance Rate.
- Unresolved Fact Handling.
- HITL Necessity.
- Source Scope Fidelity.

## 18.4. Reliability Metrics

- Quota violations.
- Duplicate executions.
- Agent deadlocks.
- Resource admission failures.
- Cross-assessment context leakage.
- Unauthorized tool invocation.
- Checkpoint recovery failures.
- Cancellation failures.
- Billing reconciliation failures.

# 19. Proposed Performance Targets

Các mục tiêu dưới đây là KPI nghiên cứu đề xuất, chưa phải kết quả benchmark đã được xác minh.

| Metric | Proposed target |
|---|---|
| End-to-end latency | Giảm ít nhất 30% so với baseline |
| Time to First Meaningful Response | Giảm ít nhất 40% |
| Duplicate investigation | Giảm ít nhất 50% |
| Tool invocation count | Giảm ít nhất 30% |
| Evidence verification latency | Giảm ít nhất 30% |
| Compliance accuracy | Không thấp hơn baseline |
| Counterevidence recall | Không thấp hơn baseline |
| Global quota violations | 0 |
| Unauthorized legal decisions | 0 |
| Cross-tenant data leakage | 0 |
| Duplicate billing | 0 |
| Agent deadlocks trong test suite | 0 |

Không chấp nhận thay đổi chỉ vì tăng throughput nếu làm giảm chất lượng quyết định hoặc phá vỡ governance.

# 20. Acceptance Criteria

## Autonomous Orchestration

- [ ] Assessment Root tự quyết định có cần sinh Researcher hay không.
- [ ] Assessment Root tự quyết định số lượng Researcher.
- [ ] Assessment Root tự thiết kế cấu trúc cây agent.
- [ ] Researcher có thể tiếp tục sinh Researcher cấp dưới.
- [ ] Lead Researcher được hình thành động.
- [ ] Không hardcode số lượng Researcher tại từng tầng.
- [ ] Không cần Admin hoặc Customer phê duyệt delegation.

## Quota Management

- [ ] Tối đa 20 Researcher trên toàn bộ cây assessment.
- [ ] Quota bao gồm Lead và tất cả hậu duệ.
- [ ] Child quota không vượt parent quota.
- [ ] Quota allocation được kiểm tra atomically.
- [ ] Quota được tái sử dụng sau terminal settlement.
- [ ] Không thể vượt quota thông qua concurrent spawning.
- [ ] Không thể tự nâng quyền hoặc quota.

## Runtime Safety

- [ ] Không deadlock khi Lead chờ agent con.
- [ ] Pause và cancellation được truyền đến toàn bộ cây.
- [ ] Resume không tạo duplicate execution.
- [ ] Failure được cô lập ở phạm vi nhiệm vụ phù hợp.
- [ ] Model invocation tiếp tục đi qua admission hiện tại.
- [ ] Không bypass token budget.
- [ ] Không tạo authority mới bên ngoài runtime governance.

## Evidence and Legal Authority

- [ ] Researcher chỉ thực hiện technical investigation.
- [ ] Nested Researcher không kế thừa governed Root tools.
- [ ] Candidate findings không tự trở thành accepted evidence.
- [ ] Assessment Root xác minh source evidence trọng yếu.
- [ ] Counterevidence không bị mất khi tổng hợp nhiều tầng.
- [ ] Assessment Root là chủ thể duy nhất quyết định applicability, compliance và risk.

## Performance

- [ ] Có baseline benchmark với cấu hình hiện tại.
- [ ] Có benchmark Flat 20 và Recursive 20.
- [ ] Có benchmark Adaptive Recursive Multi-Agent.
- [ ] Có số liệu latency, tokens, throughput và resource pressure.
- [ ] Có đánh giá chất lượng evidence và legal decisions.
- [ ] Không regression các evaluation hiện tại.
- [ ] Performance improvement được xác minh bằng execution thực tế.

# 21. Implementation Roadmap

| Phase | Scope | Priority |
|---|---|---|
| Phase 1 | Baseline profiling và compatibility verification | P0 |
| Phase 2 | Batch tools và safe parallel Root reads | P0 |
| Phase 3 | Dynamic Researcher Allocation (flat), maximum 20 | P0 |
| Phase 4 | Recursive delegation và subtree quota | P0 |
| Phase 5 | Agent execution lineage, admission và recovery | P0 |
| Phase 6 | Shared Investigation Workspace | P1 |
| Phase 7 | Hierarchical result aggregation | P1 |
| Phase 8 | Nested Agent Tree Monitoring | P1 |
| Phase 9 | Harness² optimization | P2 |
| Phase 10 | Live benchmark và production verification | P0 |

Mỗi phase phải bảo toàn các chức năng assessment hiện tại và có regression tests phù hợp. Phase 2–4 phải được đo riêng so với baseline Phase 1 để biết bước nào thực sự giảm latency.

Phase 3 chỉ được bật trên production khi admission và billing đã được xác minh với số Researcher tăng lên.

Trạng thái (2026-12-08): baseline end-to-end ở 25.8. Trạng thái triển khai từng phase ở mục 26. Hiệu quả latency của Phase 2–4 chưa được đo.

# 22. Architecture Constraints

- Tiếp tục sử dụng DeepAgents và LangGraph.
- Ưu tiên native agent execution.
- Tiếp tục sử dụng Codebase Memory Graph.
- Tiếp tục sử dụng PostgreSQL và ChromaDB.
- Không bắt buộc Neo4j.
- Không xây dựng workflow engine thứ hai nếu native execution đáp ứng yêu cầu.
- Không tạo repository sandbox riêng cho mỗi Researcher khi không cần thiết.
- Không duplicate billing hoặc admission authority.
- Không chuyển quyền quyết định pháp lý xuống Researcher.
- Không sử dụng deterministic agent allocation thay cho Agent reasoning.
- Không giảm chất lượng assessment nhằm đạt KPI latency.

# 23. Expected Research Contribution

**Autonomous Budget-Constrained Recursive Hierarchical Multi-Agent Orchestration with Dual-Graph Retrieval for AI Compliance Assessment.**

Các đóng góp nghiên cứu tiềm năng:

1. Autonomous recursive task decomposition.
2. Hierarchical agent authority delegation.
3. Budget-constrained dynamic agent allocation.
4. Dual-Graph legal and technical investigation.
5. Shared investigation context.
6. Hierarchical evidence aggregation.
7. Adaptive agent execution optimization.
8. Harness²-based orchestration improvement.

# 24. Final Design Principle

Assessment Root sở hữu toàn bộ chiến lược và thẩm quyền quyết định assessment.

Researcher tự tổ chức và tiếp tục phân rã nhiệm vụ trong phạm vi được trao quyền.

Runtime kiểm soát quota, tài nguyên, ngân sách, quyền hạn và tính an toàn của execution, nhưng không quyết định thay Agent về chiến lược nghiên cứu.

Kiến trúc hướng tới một hệ thống Multi-Agent có khả năng tự mở rộng, tự tổ chức, tự điều phối và tự tối ưu quá trình nghiên cứu, với tối đa 20 Researcher trên mỗi assessment.

Tập trung quyền quyết định pháp lý tại Assessment Root, phân tán quyền điều phối nhiệm vụ xuống cây Researcher và duy trì runtime governance thống nhất.

# 25. Phase 1 — Kết quả profiling latency (2026-12-08, v1.3)

Kết luận: chưa lượt live nào hoàn thành assessment, nên chưa có baseline. Hiện tượng chiếm nhiều lời gọi nhất là Root gọi lại `get_assessment_context`; nguyên nhân chưa xác định. Các thử nghiệm trả phí đã dừng.

## 25.1. Điều kiện đo

- Case `LATENCY-01`: repository tổng hợp `repo-13-latency-platform`, 6 Assessment Rule, accepted facts do người viết case tự đặt.
- Model `claude-sonnet-4-6` qua gateway cấu hình ở môi trường local. Mỗi cấu hình thường chỉ chạy một lượt, trong khi biến động giữa các lượt lớn.
- Tool chạy trên client giả trong bộ nhớ: thời gian tool gần bằng 0 và không phản ánh API, database hay sandbox production.
- Benchmark mode `LIVE` không chạy được nguyên trạng: `UsageMeteringMiddleware` đòi execution lease (`MISSING_EXECUTION_CONTEXT`). Các lượt đo bỏ qua billing admission bằng script tạm, không nằm trong repository.
- Trần mỗi lượt: 120 model call, 40 phút.

## 25.2. Các lượt live

"Chỉ đọc context" là số model call mà tool duy nhất được yêu cầu là `get_assessment_context` (tính cả lần đầu).

| Lượt | Cấu hình | Thời gian | Model call | Chỉ đọc context | Ngôn ngữ câu hỏi | Kết thúc |
|---|---|---:|---:|---:|---|---|
| 1 | Hành vi production, delegation tắt, chưa có fact | 177 s | 25 | 12 | vi | Chờ người dùng |
| 2 | Delegation bật, chưa có fact | 158 s | 20 | 9 | vi | Chờ người dùng |
| 3 | 3 fact | 283 s | 49 | 12 | vi | Chờ người dùng |
| 4 | Thử: metadata runtime trong system prompt, 3 fact | 90 s | 14 | 1 | en | Chờ người dùng |
| 5 | Thử: metadata sau opening message và sửa wording, 4 fact | 472 s | 82 | 2 | en | Chờ người dùng |
| 6 | Hành vi production, 4 fact, tự trả lời câu hỏi | 790 s | 120 | 64 | Không hỏi | Chạm trần |
| 7 | Thử: trả lời ngắn khi context không đổi | 69 s | 12 | 2 | Không hỏi | Lỗi client giả |
| 8 | Như lượt 7, client giả đã bổ sung | 857 s | 120 | 69 | vi | Chạm trần |

Tổng 8 lượt: khoảng 18,3 triệu input token, phần lớn cached. Gateway không báo giá.

Quan sát:

- Gần như toàn bộ wall time là thời gian model (xem giới hạn của client giả ở 25.1).
- Ở lượt 6 và 8, hơn một nửa model call (44–45% thời gian model) chỉ để đọc lại context. Không quyết định rule nào được chấp nhận.
- Root không gọi `task()` lần nào, kể cả khi delegation bật (lượt 2).
- Lượt 6 có một `submit_rule_decision`, bị từ chối ngay với `SEMANTIC_VERIFICATION_FAILED` mà không gọi model review. Independent review chưa từng chạy live.
- Hai cách đổi vị trí metadata (lượt 4, 5) ít đọc lại hơn nhưng câu hỏi chuyển sang tiếng Anh, trong khi production ép `vi`. Đã revert.
- Lượt 8 hỏi người dùng 3 lần về cùng chủ đề đồng ý của bệnh nhân; câu trả lời tự động của script quá chung nên không giải quyết được.

## 25.3. Thử nghiệm lấy mẫu một request đang lặp

Một lượt chạy được dừng sau 3 lần đọc context liên tiếp (31 model call), lưu request kế tiếp, rồi gửi lại nhiều lần mà không thực thi tool.

| Biến thể (10 mẫu mỗi loại) | Chỉ đọc lại context | Hành động khác |
|---|---:|---:|
| Nguyên trạng | 8 | 2 |
| Bỏ metadata cuối request | 6 | 4 |
| Bỏ `get_assessment_context` khỏi danh sách tool | 0 | 10 |

Ở biến thể thứ ba: 6 mẫu gọi `get_assessment_context_page`, 2 gọi `ls`, 2 gọi `write_todos`; không mẫu nào đọc source, rule hay văn bản luật. Chỉ lưu tên tool, nên không biết các trang được yêu cầu là mới hay lặp. Lời gọi đầu sau khi đổi danh sách tool mất cache, các lời sau đọc cache lại.

## 25.4. Hướng đã thử và không giữ

| Hướng | Kết quả |
|---|---|
| Đổi vị trí metadata runtime | Giảm đọc lại trong một lượt mỗi cách, nhưng mất tiếng Việt; lượt 5 chậm hơn |
| Trả lời "unchanged" khi context không đổi | 63/69 lần đọc nhận trả lời ngắn, model vẫn lặp; đã gỡ |
| Ẩn `get_assessment_context` một lượt | Chưa triển khai; mẫu thử cho thấy model chủ yếu chuyển sang tool đọc context khác |

Metadata cuối request không phải thứ duy trì vòng lặp (chênh lệch 8 và 6 trên 10 mẫu có thể do ngẫu nhiên). Các thử nghiệm lấy mẫu không cho biết điều gì khởi phát vòng lặp.

## 25.5. Điểm còn mở

1. **Một run thật trong database local không lặp như benchmark** (xem 25.7). Chỉ có một run, nên chưa kết luận được cho production.
2. Giả thuyết chưa thử: system prompt, opening message và mô tả tool đều yêu cầu gọi hoặc reload context; lịch sử chứa nhiều lần gọi lặp để model bắt chước.
3. Bước rẻ nhất nếu điều tra tiếp: gửi cùng request đã lưu tới một model khác.
4. Baseline end-to-end đã có (25.8) và một lượt harness mới (25.9); mỗi cấu hình mới có một lượt.

## 25.6. Phần đã có trong repository

- Đã commit (`05ac10deb`): timing recorder và probe test đệ quy `task()`.
- Chưa commit: case `LATENCY-01` và repository tổng hợp, `accepted_facts` trong benchmark schema, client giả được bổ sung các method còn thiếu, test đi kèm.

## 25.7. Đối chiếu với một run thật (checkpoint LangGraph, đọc-only)

Database local chỉ còn một thread Assessment Root có lịch sử model turn (ngày 2026-12-02 đến 2026-12-03). Chỉ đọc tên tool, không đọc nội dung message.

| Chỉ số | Run thật | Benchmark lượt 6 và 8 |
|---|---:|---:|
| Model turn | 37 | 120 (chạm trần) |
| Tool call trên mỗi turn | 2,9 | 1,5 |
| Turn chỉ đọc context | 10 (27%) | 64 và 69 (53% và 57%) |
| Chuỗi chỉ đọc context dài nhất | 2 | 6 |
| Quyết định rule được chấp nhận | 2 | 0 |

Trong 10 turn chỉ đọc context của run thật, 6 turn ngay sau `open_human_request` (reload sau resume, đúng yêu cầu của instructions) và 1 turn là lời gọi đầu tiên.

Giới hạn: một run duy nhất; tên model route khác benchmark; repository và rule khác; code tại thời điểm đó đã có metadata cuối request nhưng không xác minh được phiên bản đang chạy. Trạng thái `AssessmentRuntime` của các assessment trong database này là `FAILED`; chưa tìm nguyên nhân.

Về model route: run thật dùng `nghi/claude-sonnet-4.6`, là tên trong `config/model_routes.yaml` cho đến khi đổi thành `claude-sonnet-4-6` ngày 2026-12-06 (`4946a8bc6`). Gateway đang cấu hình không liệt kê tên cũ (có `claude-sonnet-4-6` và `claude-sonnet-4.6`); chưa thử gọi tên cũ. `.env` được sửa ngày 2026-12-05, sau run thật, nên endpoint khi đó có thể khác. 38 lời gọi `assessment-root` của run thật sinh trung bình 375 output token (benchmark khoảng 100–110) và không báo cached input. Có thể đổi route cho benchmark bằng `LCSP_MODEL_ROUTES_FILE` mà không sửa repository.

Thử bổ sung: gửi request đã lưu 10 lần tới `claude-sonnet-4.6`: 0/10 chỉ đọc lại context, 10/10 đọc file, rule hoặc trang context (so với 8/10 chỉ đọc lại trên `claude-sonnet-4-6`, đo trước đó cùng ngày, không xen kẽ). Một request, 10 mẫu; chưa chạy cả lượt trên route này. Người dùng cho biết model của run thật là `claude-sonnet-4-6`; checkpoint và `ModelUsageReceipt` ghi tên `nghi/claude-sonnet-4.6`.

## 25.8. Lượt đầu tiên hoàn thành: `claude-sonnet-4.6` (lượt 9)

Chạy từ bản sao commit `05ac10deb` kèm các file benchmark (harness cũ), route tạm qua `LCSP_MODEL_ROUTES_FILE`, `max_tokens` ghim 128000; request đầu tiên chỉ khác các lượt trước ở tên model.

| Chỉ số | Lượt 9 (`claude-sonnet-4.6`) | Lượt 8 (`claude-sonnet-4-6`) |
|---|---:|---:|
| Thời gian | 556 s | 857 s (chạm trần) |
| Model call | 49 (40 Root, 9 transform) | 120 |
| Tool call | 134 | 176 |
| Chỉ đọc context | 1 | 69 |
| Rule được quyết định | 6/6 | 0 |
| Input token (cached) | 1,96 triệu (1,08 triệu) | 5,66 triệu (5,63 triệu) |

Assessment đạt `COMPLETE`, cả 6 quyết định khớp đáp án của case, evidence khớp. Benchmark vẫn chấm `passed=false` vì Root hỏi người dùng 1 câu mà đáp án không dự kiến. 14 lần `submit_rule_decision`: 6 được nhận, 6 bị `SEMANTIC_VERIFICATION_FAILED`, 2 sai tham số.

Giới hạn: một lượt; client giả; bỏ qua billing; câu hỏi được trả lời tự động. Route production vẫn là `claude-sonnet-4-6`; chưa kiểm tra allowlist hay tariff billing cho `claude-sonnet-4.6`.

## 25.9. Harness mới (lượt 10, `claude-sonnet-4.6`, delegation tắt)

Chạy từ bản sao working tree gồm instruction, skill, prompt, loại câu hỏi mới và bản sửa `control_type`; **chưa** gồm code delegation ở mục 26. Cùng case, cùng route tạm, delegation tắt như lượt 9.

| Chỉ số | Lượt 9 (harness cũ) | Lượt 10 (harness mới) |
|---|---:|---:|
| Thời gian | 556 s | 684 s (+23%) |
| Model call | 49 (40 Root, 9 transform) | 74 (67 Root, 7 transform) |
| Tool call | 134 | 206 |
| `grep` / `read_file` | 26 / 32 | 62 / 47 |
| Input token (cached) | 1,96 triệu (1,08 triệu) | 3,81 triệu (1,94 triệu) |
| Output token | 29.750 | 29.621 |
| Câu hỏi cho người dùng | 1 (không dự kiến) | 0 |
| `passed` | false | true |

Harness mới chấm đạt nhưng **chậm hơn và tốn khoảng gấp đôi input token**. Có 2 lần model gọi `glob` thiếu `pattern`. Mỗi cấu hình một lượt, nên chưa tách được dao động ngẫu nhiên; chưa xác định thay đổi nào làm tăng số lượt tìm kiếm. Mục tiêu giảm latency của ticket **chưa đạt** theo số đo hiện có.

## 25.10. Lượt 11–17: delegation bật/tắt và ép delegation (`claude-sonnet-4.6`)

Cùng case, route tạm, client giả, bỏ qua billing. Trần 120 model call, riêng lượt 16 và 17 trần 60.

| Lượt | Code | Delegation | Thời gian | Model call | Input token | Kết quả |
|---|---|---|---:|---:|---:|---|
| 11 | harness + delegation | bật | 364 s | 31 | 1,59 triệu | `FAILED` do không tiến triển |
| 12 | như trên | bật | 538 s | 51 | 2,93 triệu | `FAILED` do không tiến triển; 16/16 lần bị từ chối vì `COUNTEREVIDENCE_NOT_CHECKED` |
| 13 | như trên | tắt | 1143 s | 90 | 5,42 triệu | Hoàn thành, verdict đúng; trượt ở kiểm tra câu hỏi |
| 14 | sửa hint | tắt | 724 s | 63 | 2,74 triệu | Hoàn thành, verdict đúng; trượt ở kiểm tra câu hỏi |
| 15 | sửa hint | bật | 1258 s | 106 | 6,44 triệu | `FAILED` do không tiến triển (reviewer từ chối) |
| 16 | ép delegation | bật | 111 s | 7 | 0,21 triệu | `FAILED`: `quota:value_error` |
| 17 | sửa `quota`, ép delegation | bật | 543 s | 60 (chạm trần) | 1,65 triệu | Delegation chạy; dừng ở trần, 2 quyết định được xác minh |

- **Root chưa lần nào tự gọi `task`** trong các lượt bật delegation không ép (11, 12, 15, và lượt 2 ở 25.2). Vì vậy chưa chạy so sánh flat/đệ quy: các nhánh sẽ đo cùng một hành vi.
- Lượt bật delegation không ép thất bại 3/3, lượt tắt hoàn thành 2/2. Mẫu nhỏ và không lượt nào gọi `task`, nên **chưa xác định nguyên nhân**.
- Lượt 16 và 17 thêm một dòng prompt chỉ dùng cho thử nghiệm (không có trong repository) yêu cầu hai lời gọi `task` với `quota` 2.
- Lượt 17: 2 `task` từ Root chạy song song và 2 `task` lồng trong researcher, cả 4 `OK`; 31 model call của Root, 24 của researcher, 5 của reviewer; tối đa 2 model call đồng thời. 30/31 model call của Root diễn ra sau khi researcher trả về, Root vẫn tự đọc (21 `read_file`, 17 `grep`) và cite source. Trong lượt này delegation làm **thêm** việc, chưa thay được việc của Root.

### Lượt 18: candidate hướng dẫn delegation (Phase 9)

Dòng prompt chỉ dùng cho thử nghiệm: giao mọi câu hỏi source độc lập ngay đầu (tối đa 4 task, `quota` 1); sau đó không tìm lại, chỉ `read_file` và `cite_repository_source` đúng các range được báo cáo. Trần 120 model call.

| Chỉ số | Lượt 14 (delegation tắt) | Lượt 18 (candidate) |
|---|---:|---:|
| Thời gian | 724 s | 1207 s |
| Model call | 63 | 119 (82 Root, 24 researcher, 13 reviewer) |
| Input token | 2,74 triệu | 6,29 triệu |

4 task chạy song song và đều `OK` (tối đa 3 model call đồng thời). Assessment `COMPLETE`, verdict khớp, không vi phạm authority; `passed=false` vì evidence và HITL không khớp. Root **không làm theo** phần "không tìm lại": sau đó vẫn gọi 89 `grep` và 45 `read_file`. 79/82 model call của Root diễn ra sau khi researcher trả về. **Candidate bị loại, không đưa vào repository.** Một lượt, không đủ để kết luận mọi cách viết instruction đều thất bại.

`cite_repository_source` chỉ trả về evidence ID, không trả nội dung dòng, và instruction bắt Root đọc lại các range researcher báo cáo trước khi cite. Quy tắc này bảo vệ evidence authority nên không đổi khi chưa có quyết định của owner.

## 25.11. Hai lỗi do model thật phát hiện

1. **`quota` bị governance từ chối** (do code của nhánh này). `StopSchemaRepairMiddleware` kiểm tra tham số theo schema nó nhìn thấy, mà `DelegationMiddleware` đổi schema ở phía trong. Sửa: đặt `DelegationMiddleware` trước governance; chế độ flat cũng giữ schema có `quota` và bỏ qua giá trị. Có test đi kèm.
2. **Hint khi bị từ chối vì thiếu counterevidence** (có sẵn từ trước). Model ghi coverage nhưng không cite. Sửa: hint yêu cầu thêm `evidenceId` vào `references`. Sau khi sửa, lượt 14, 15 và 17 mỗi lượt có 1 lần lỗi này.

## 25.12. Kiểm tra production (chỉ đọc, 2026-12-08)

Production chạy `8af90524f`, là tổ tiên của nhánh này; các process online, API health 200. Chưa đặt `LCSP_RESEARCHERS_PER_ASSESSMENT` và `LCSP_RESEARCHER_RECURSION`. Route là `claude-sonnet-4-6`, model đã lặp ở các lượt local trước. **Code mới chưa được kiểm chứng trên production** vì chưa commit và chưa deploy.

# 26. Trạng thái triển khai theo Roadmap (2026-12-08)

| Phase | Trạng thái | Ghi chú |
|---|---|---|
| 1 | Xong | Timing recorder, case `LATENCY-01`, baseline 25.8 |
| 2 | Xong | Lượt chỉ gồm tool đọc chạy song song. Batch tool đã nghiên cứu và không xây (26.1) |
| 3 | Code xong, chưa bật rộng; chưa lần nào model tự delegate (25.10) | Mặc định vẫn 4; `LCSP_RESEARCHERS_PER_ASSESSMENT` (tối đa 20) |
| 4 | Xong | `task` nhận `quota`; researcher giao việc tiếp trong quota. Đã chạy với model thật khi ép (lượt 17) |
| 5 | Xong | Lineage lồng nhau, Stop/resume toàn cây, tối đa 3 model call đồng thời khi tính phí |
| 6 | Xong (tối thiểu) | Report được lưu ở `/.lcsp/agent/research/` |
| 7 | Xong (instruction) | Quy tắc tổng hợp trong instruction researcher; chưa thêm skill mới (15.2) |
| 8 | Xong, trừ task objective | Xem 26.3 |
| 9 | Đã chẩn đoán; không có candidate được nhận | Offline: 10 nhánh scripted đều 5/5, không nhánh nào hơn baseline. Live: 1 candidate delegation chậm hơn và bị loại (lượt 18) |
| 10 | Một phần | Đã có lượt live (25.10) và kiểm tra production chỉ đọc (25.12). Chưa đạt mục tiêu latency; PR #770 vào `develop` đang mở, chưa merge, chưa deploy |

## 26.1. Quyết định Phase 2

Mục 11.2 yêu cầu nghiên cứu. Kết luận: không xây 5 batch tool. Model đã phát nhiều tool call trong một lượt (trung bình 2,73 ở lượt 9). Trong trace của lượt 9 và lượt 10, không có trường hợp nào các lượt Root liên tiếp mỗi lượt chỉ gọi một tool cùng nhóm batch, tức là batch tool không bớt được model turn nào theo tiêu chí này (tiêu chí không xét các lượt cách nhau). Điểm tuần tự thực sự là lock của Root; lock được bỏ khi **mọi** call trong lượt đều là đọc. Lượt có tool ghi vẫn tuần tự để `record_search_coverage` không mất dấu tìm kiếm.

## 26.2. Triển khai

- Deploy API và web trước hoặc cùng worker: API cũ từ chối activity của researcher lồng nhau, và schema monitoring cũ từ chối các trường mới.
- Chỉ tăng quota trên production sau khi xác minh admission và billing. API giới hạn 3 admission đồng thời cho mỗi ví khách hàng; nhiều assessment cùng ví vẫn có thể tranh chấp và chưa có retry.
- Chỉ lỗi quá giới hạn bước của một researcher được cô lập; lỗi billing hoặc provider vẫn làm hỏng cả run.
- Đường async có một test về quota; Stop/resume async chưa có test.

## 26.3. Monitoring

Đã có: cây cha–con thật, role, status, quota được cấp và chưa dùng, số researcher đang chạy/chờ, số model call, tool call, token, thời gian chờ suất gọi model, thời gian truy vấn graph, thời gian xác minh evidence (`cite_repository_source`), mã lý do lỗi (không giữ nội dung lỗi). Researcher bị Stop hiển thị `WAITING` thay vì `FAILED`.

Chưa có: task objective. Monitor được thiết kế chỉ giữ metadata, không giữ prompt hay dữ liệu khách hàng; hiển thị objective cần một quyết định riêng về quyền riêng tư.

## 26.4. Giới hạn benchmark

- Cấu hình 18.1: A = delegation tắt; B = `LCSP_RESEARCHER_RECURSION=off`, quota 4; C = recursion off, `LCSP_RESEARCHERS_PER_ASSESSMENT=20`; E = recursion bật, quota 20. D (phân cấp, không đệ quy sâu) và F (có batch tool) chưa có cấu hình riêng. Instruction giữ nguyên giữa các nhánh, nên ở nhánh flat model vẫn đọc được hướng dẫn về quota và quota bị bỏ qua.
- Root không tự delegate (25.10), nên so sánh A/B/C/E chưa có ý nghĩa cho đến khi instruction khiến model dùng `task`.
- Benchmark chạy trên bản sao tạm của repository fixture, vì report của researcher được ghi vào `.lcsp/agent` của workspace.
- Mô tả của field cấp cao nhất đăng ký dạng `Owner.field` không tới được model (có sẵn từ trước, chưa sửa).
