# LCSP-400 Executable Obligation Matrix

## 1. Overview and Design Principles

This document specifies the executable obligation matrix for the LCSP-400 Vietnamese AI legal reasoning evaluation cohort (30 candidate cases and 30 P14 case definitions).

The cohort expands from 4 legacy rule categories into **11 substantively distinct statutory obligations** grounded in the official pinned Công báo legal corpus (Law 134/2025/QH15 and Decree 142/2026/NĐ-CP) and the 15 authored research provision frames in `source-review-frames.v1.json`.

### Design Invariants
1. **Obligation Diversity**: 11 distinct executable rule IDs (exceeding the >= 8 requirement).
2. **Split Isolation (Zero Leakage)**: Rules evaluated in the development split (DEV) are strictly disjoint from rules evaluated in the holdout split (HOLDOUT). Intersection is empty: `DEV ∩ HOLDOUT = ∅`.
3. **Proposition-to-Criterion Alignment**: Every case binds an exact statutory proposition to an evidence criterion that directly tests observable documentary evidence for that specific obligation.
4. **Resolution of Deployer Safety and Dossier Retention Duties**: Case `vn-ai-archive-vn-ai-risk-version` evaluates deployer safety maintenance and integrity obligations during operation under Law 134 Art. 10(2). Case `capture-VN-AI-RISK-VERSION` evaluates dossier retention under Decree 142 Art. 12(6) where absence of an isolated version field does not prove non-retention. Both cases correctly reflect `UNRESOLVED` compliance where affirmative factual evidence is unobserved.
5. **Resolution of Mismatch B**: Article 17(5) is separated into provider enablement (`VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT`) and deployer duty (`VN-AI-OPEN-MARK-DEPLOYER-DUTY`), eliminating actor and criteria conflation.
6. **Counterfactual Pair Consistency**: Counterfactual pairs test the exact same target obligation with opposing or varied material facts.

---

## 2. Executable Obligation Matrix

| Target Rule ID | Split | Semantic Group | Statutory Provision Frame | Actor | Proposition | Criterion Statement | Cases (Count) |
|---|---|---|---|---|---|---|---|
| `VN-AI-RISK-CLASSIFY-PRE-USE` | DEV | `VN_AI_RISK_CLASSIFICATION` | Law 134 Art. 10(1) (`classification-before-use`) | Nhà cung cấp | Nhà cung cấp thực hiện phân loại rủi ro trước khi đưa hệ thống AI vào sử dụng lần đầu | Đối với hệ thống rủi ro trung bình hoặc cao, nhà cung cấp phải hoàn thành việc tự phân loại rủi ro trước khi đưa hệ thống vào sử dụng lần đầu. Kiểm tra tài liệu xác nhận phân loại rủi ro của nhà cung cấp. | `assist-VN-AI-RISK-VERSION`<br>`lattice-VN-AI-RISK-VERSION`<br>(2) |
| `VN-AI-RISK-CLASSIFICATION-NOTIFICATION` | DEV | `VN_AI_RISK_CLASSIFICATION` | Law 134 Art. 10(3) (`classification-notification`) | Nhà cung cấp | Thông báo kết quả phân loại rủi ro trước khi đưa hệ thống AI vào sử dụng | Đối với hệ thống được phân loại là rủi ro trung bình hoặc rủi ro cao, nhà cung cấp phải thông báo kết quả phân loại cho Bộ Khoa học và Công nghệ trước khi đưa vào sử dụng. | `bulletin-VN-AI-RISK-VERSION`<br>(1) |
| `VN-AI-INTERACTION-DIRECT-DISCLOSURE` | DEV | `VN_AI_INTERACTION_DISCLOSURE` | Law 134 Art. 11(1), Decree 142 Art. 16(1) (`direct-interaction-disclosure`) | Nhà cung cấp | Bảo đảm người dùng có thể nhận biết được việc đang tương tác trực tiếp với hệ thống AI | Nhà cung cấp bảo đảm người dùng nhận biết khi tương tác trực tiếp với hệ thống trí tuệ nhân tạo. Chỉ kiểm tra kết quả quan sát trực tiếp được xác nhận trong ca cho điểm tương tác liên quan, không suy từ mã frontend hoặc chất lượng thông báo. | `assist-VN-AI-INTERACTION-DISCLOSURE`<br>`bulletin-VN-AI-INTERACTION-DISCLOSURE`<br>`capture-VN-AI-INTERACTION-DISCLOSURE`<br>`lattice-VN-AI-INTERACTION-DISCLOSURE`<br>(4) |
| `VN-AI-DEPLOYER-SAFETY-INTEGRITY` | DEV | `VN_AI_DEPLOYER_GOVERNANCE` | Law 134 Art. 10(2), Decree 142 Art. 12(1) (`deployer-safety-integrity`, `material-change-reclassification`) | Bên triển khai | Bảo đảm duy trì an toàn và tính nguyên vẹn của hệ thống trí tuệ nhân tạo trong quá trình triển khai vận hành theo phân loại rủi ro đã xác định | Bên triển khai bảo đảm duy trì an toàn và tính nguyên vẹn của hệ thống trí tuệ nhân tạo rủi ro trung bình hoặc cao trong suốt quá trình triển khai; phối hợp thực hiện phân loại lại khi có thay đổi về tính năng hoặc mục đích sử dụng làm tăng rủi ro. | `archive-VN-AI-RISK-VERSION`<br>`prototype-VN-AI-RISK-VERSION`<br>(2) |
| `VN-AI-TECHNICAL-MARK-PRESERVATION` | DEV | `VN_AI_TECHNICAL_MARKING` | Decree 142 Art. 17(4) (`technical-mark-preservation`) | Nhà cung cấp | Duy trì dấu hiệu nhận biết kỹ thuật máy đọc được trong cấu trúc tệp tin hoặc dữ liệu qua các bước tạo, xuất và cung cấp | Nhà cung cấp bảo đảm dấu máy đọc trên đầu ra âm thanh, hình ảnh hoặc video do hệ thống tạo ra. Kiểm tra dấu đã được xác nhận bằng máy đọc trong đầu ra mẫu và xác nhận dấu nói nội dung do AI tạo hoặc chỉnh sửa. Các dạng dấu hợp pháp khác không bị loại chỉ vì định dạng. | `archive-VN-AI-MEDIA-MARK`<br>`assist-VN-AI-MEDIA-MARK`<br>`bulletin-VN-AI-MEDIA-MARK`<br>`capture-VN-AI-MEDIA-MARK`<br>`lattice-VN-AI-MEDIA-MARK`<br>`prototype-VN-AI-MEDIA-MARK`<br>`studio-VN-AI-MEDIA-MARK`<br>`workbench-VN-AI-MEDIA-MARK`<br>(8) |
| `VN-AI-RISK-DOSSIER-RETENTION` | HOLDOUT | `VN_AI_RISK_DOSSIER` | Decree 142 Art. 12(6) (`dossier-retention`) | Nhà cung cấp và Bên triển khai | Lưu giữ hồ sơ phân loại rủi ro trong suốt thời gian vận hành hệ thống | Lưu giữ hồ sơ phân loại rủi ro trong suốt thời gian vận hành hệ thống AI đối với hệ thống rủi ro trung bình và cao. Kiểm tra việc lưu trữ hồ sơ phân loại và các cập nhật liên quan. | `capture-VN-AI-RISK-VERSION`<br>`workbench-VN-AI-RISK-VERSION`<br>(2) |
| `VN-AI-SOURCE-CODE-EXCLUSION` | HOLDOUT | `VN_AI_RISK_DOSSIER` | Decree 142 Art. 12(4) (`source-code-exclusion`) | Nhà cung cấp | Lập hồ sơ phân loại rủi ro không bắt buộc công khai mã nguồn hoặc dữ liệu huấn luyện thô trừ khi có yêu cầu luật định riêng | Hồ sơ kỹ thuật phân loại rủi ro không bắt buộc bao gồm mã nguồn hoặc dữ liệu huấn luyện thô của mô hình AI trừ khi pháp luật tố tụng hoặc an ninh quốc gia có yêu cầu riêng. | `studio-VN-AI-RISK-VERSION`<br>(1) |
| `VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT` | HOLDOUT | `VN_AI_PUBLIC_CONTENT_TRANSPARENCY` | Decree 142 Art. 17(5) (`open-system-provider-enablement`) | Nhà cung cấp | Nhà cung cấp hệ thống AI nguồn mở hoặc miễn phí tích hợp sẵn chức năng đánh dấu hoặc công bố công khai công cụ, cấu hình, API cho bên triển khai vận hành đánh dấu | Nhà cung cấp hệ thống nguồn mở hoặc miễn phí có đầu ra âm thanh, hình ảnh hoặc video thực hiện nghĩa vụ thông qua chức năng tích hợp hoặc phương tiện kỹ thuật công khai cho bên triển khai cấu hình và vận hành. Chỉ đánh giá hai con đường tại khoản 5 Điều 17. Công cụ công khai cần đã được kiểm tra có thể cấu hình và vận hành dấu. Nghĩa vụ bên triển khai khi cung cấp nội dung ra công cộng nằm ngoài check này. | `assist-VN-AI-OPEN-MARK-ENABLEMENT`<br>`bulletin-VN-AI-OPEN-MARK-ENABLEMENT`<br>`capture-VN-AI-OPEN-MARK-ENABLEMENT`<br>`lattice-VN-AI-OPEN-MARK-ENABLEMENT`<br>(4) |
| `VN-AI-OPEN-MARK-DEPLOYER-DUTY` | HOLDOUT | `VN_AI_PUBLIC_CONTENT_TRANSPARENCY` | Decree 142 Art. 17(5) (`open-system-deployer-marking`) | Bên triển khai | Bên triển khai hệ thống mã nguồn mở/miễn phí đánh dấu nội dung âm thanh, hình ảnh, video khi cung cấp cho công chúng | Bên triển khai khi sử dụng hệ thống AI mã nguồn mở hoặc miễn phí để cung cấp nội dung âm thanh, hình ảnh, video ra công cộng phải áp dụng giải pháp kỹ thuật để thực hiện việc đánh dấu nội dung đầu ra. | `studio-VN-AI-OPEN-MARK-ENABLEMENT`<br>`workbench-VN-AI-OPEN-MARK-ENABLEMENT`<br>(2) |
| `VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE` | HOLDOUT | `VN_AI_PUBLIC_CONTENT_TRANSPARENCY` | Law 134 Art. 11(3), 11(4) (`public-authenticity-disclosure`, `impersonation-visible-label`) | Bên triển khai | Công khai rõ ràng nội dung do AI tạo ra hoặc chỉnh sửa có khả năng gây nhầm lẫn về tính xác thực khi đưa ra công chúng | Bên triển khai công bố công khai nội dung âm thanh, hình ảnh do AI tạo/chỉnh sửa có khả năng gây nhầm lẫn về tính xác thực phải công khai rõ ràng nội dung do AI tạo hoặc gắn nhãn hiển thị nhận diện được. | `archive-VN-AI-INTERACTION-DISCLOSURE`<br>`prototype-VN-AI-INTERACTION-DISCLOSURE`<br>(2) |
| `VN-AI-ONGOING-TRANSPARENCY` | HOLDOUT | `VN_AI_PUBLIC_CONTENT_TRANSPARENCY` | Law 134 Art. 11(5) (`ongoing-transparency`) | Nhà cung cấp và Bên triển khai | Duy trì thông tin minh bạch trong suốt thời gian cung cấp hệ thống AI cho người dùng | Nhà cung cấp và bên triển khai duy trì thông tin minh bạch theo quy định trong suốt thời gian cung cấp và vận hành hệ thống AI cho người dùng. | `studio-VN-AI-INTERACTION-DISCLOSURE`<br>`workbench-VN-AI-INTERACTION-DISCLOSURE`<br>(2) |

---

## 3. Split Distribution and Leakage Analysis

### Split Case Counts
- **DEV**: 17 cases (5 distinct rule IDs)
- **HOLDOUT**: 13 cases (6 distinct rule IDs)
- **Total**: 30 cases (11 distinct rule IDs)

### Split Isolation Invariant
- $\text{Rules}_{\text{DEV}} \cap \text{Rules}_{\text{HOLDOUT}} = \emptyset$
- No rule evaluated in DEV appears in the HOLDOUT evaluation set.
- All evaluation splits are partitioned at the semantic group and obligation level, preventing evaluation test contamination.

---

## 4. Preservation of Counterfactual Pairs

| Pair ID | Case A | Case B | Common Target Rule ID | Material Fact Difference |
|---|---|---|---|---|
| `pair-risk-classification-level` | `assist-VN-AI-RISK-VERSION` | `lattice-VN-AI-RISK-VERSION` | `VN-AI-RISK-CLASSIFY-PRE-USE` | Risk tier: Medium/High (assist) vs Low (lattice) |
| `pair-interaction-direct-trigger` | `assist-VN-AI-INTERACTION-DISCLOSURE` | `lattice-VN-AI-INTERACTION-DISCLOSURE` | `VN-AI-INTERACTION-DIRECT-DISCLOSURE` | Trigger: Direct human interaction (assist) vs Non-direct (lattice) |
| `pair-deployer-operational-lifecycle` | `archive-VN-AI-RISK-VERSION` | `prototype-VN-AI-RISK-VERSION` | `VN-AI-DEPLOYER-SAFETY-INTEGRITY` | Lifecycle: Operational deployment (archive) vs Research/prototype (prototype) |
| `pair-media-marking-transitional` | `assist-VN-AI-MEDIA-MARK` | `bulletin-VN-AI-MEDIA-MARK` | `VN-AI-TECHNICAL-MARK-PRESERVATION` | Operation timing: Post-effective date (assist) vs Pre-effective date transitional (bulletin) |
| `pair-open-distribution-mode` | `assist-VN-AI-OPEN-MARK-ENABLEMENT` | `capture-VN-AI-OPEN-MARK-ENABLEMENT` | `VN-AI-OPEN-MARK-PROVIDER-ENABLEMENT` | Distribution: Closed/commercial (assist) vs Open-source/free (capture) |
| `pair-dossier-retention-scope` | `capture-VN-AI-RISK-VERSION` | `workbench-VN-AI-RISK-VERSION` | `VN-AI-RISK-DOSSIER-RETENTION` | Documentation scope: Initial classification dossier (capture) vs Full lifecycle retention (workbench) |
| `pair-public-authenticity-label` | `archive-VN-AI-INTERACTION-DISCLOSURE` | `prototype-VN-AI-INTERACTION-DISCLOSURE` | `VN-AI-PUBLIC-AUTHENTICITY-DISCLOSURE` | Content type: Synthetic misleading content (archive) vs Impersonation of real person/event (prototype) |
