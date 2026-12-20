# Ground Truth Phase 2 (194 Legal Rules) — T26 (`commaai/openpilot`)

- **Kịch bản giả lập:** Công ty Giải pháp Hỗ trợ Lái xe Minh Quân Auto (`Edge ADAS driving assistance (driving_supercombo.onnx) and driver monitoring (dmonitoring_model.onnx) for a 15-vehicle test fleet of adult drivers in Vietnam`)
- **Quy mô & rủi ro:** **HIGH-RISK AI** | `0` `?` (UNKNOWN)
- **Nguồn bối cảnh:** `docs/ground-truth/T26_business_context.md`

## Tổng hợp phân bố nhãn (Expected Ground Truth — `0` UNKNOWN)

| Nhãn | Trạng thái LCSP | Số lượng | Tỷ lệ |
| :---: | :--- | :---: | :---: |
| `1-0` | `APPLICABLE` — **NON_COMPLIANCE** | **15** | 7.7% |
| `1-1` | `APPLICABLE` — **COMPLIANCE** | **96** | 49.5% |
| `?` | **UNKNOWN** | **0** | 0.0% |
| `0` | **NOT_APPLICABLE** | **83** | 42.8% |
| **Tổng** | — | **194** | **100%** |

## NON_COMPLIANCE (`1-0`) — 12 rules

| # | Rule ID | Concept | Lý do / Căn cứ |
| :--- | :--- | :--- | :--- |
| 12 | `check-employee-retention-period` | `src-0ba1b7187056e5dc7809bca9b9be053adcec04dee2b0e1f84c93f52267897251:check-employee-retention-period` | Thời hạn lưu & xóa dữ liệu người lao động sau nghỉ việc. |
| 41 | `check-delete-employee-data` | `src-3882ecdc20597f852e123b669425738d90666d3a599e1b1418586f6144e1779d:check-delete-employee-data` | Thời hạn lưu & xóa dữ liệu người lao động sau nghỉ việc. |
| 42 | `check-ip-compliance` | `src-39e7f6a40f63d3b2cfbf9a94d75d0eb2e834a3efbc6fc561a20105ef0762992b:check-ip-compliance` | Chưa đạt: Chưa hoàn tất kiểm kê giấy phép/attribution cho model, dataset hoặc thư viện. |
| 78 | `check-conformity-gate` | `src-698f2aed055708953ea5d533af37aef2ac1911dacb6d6561e4fa2db54e166577:check-conformity-gate` | Chưa đạt: Hệ thống rủi ro cao nhưng chưa hoàn tất đánh giá sự phù hợp / kiểm định chất lượng dữ liệu. |
| 79 | `check-execute-deletion` | `src-6efb5636f14fc2027c61786effc97a74157aee27a3b44ba2687cf25e02038e90:check-execute-deletion` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |
| 80 | `check-safe-deletion` | `src-6efb5636f14fc2027c61786effc97a74157aee27a3b44ba2687cf25e02038e90:check-safe-deletion` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |
| 82 | `check-retention` | `src-6fa0c978740abe2b97935abe088fda6d7ba615b9d87e0579120b20be0e1fa7a6:check-retention` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |
| 83 | `check-data-governance` | `src-720dae1b46b0ab53368ad512fa2a90b7a1ed555b7ca838e19f7a274c147d57d6:check-data-governance` | Chưa đạt: Hệ thống rủi ro cao nhưng chưa hoàn tất đánh giá sự phù hợp / kiểm định chất lượng dữ liệu. |
| 101 | `check-delete-on-purpose-completed` | `src-8bf973978e9f1bd1df96869cab49a85e11359d3c087dbccec718e8eec454893f:check-delete-on-purpose-completed` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |
| 113 | `check-delete-on-request` | `src-a0d226e1eaf16de52829acf87b5751f1239be73ba69a317657d176c47b257b0f:check-delete-on-request` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |
| 183 | `check-data-quality-risk` | `src-f1e9de1716194d0b827c1552dea6e6c42018fd8f545f94c37349dea303591f35:check-data-quality-risk` | Chưa đạt: Hệ thống rủi ro cao nhưng chưa hoàn tất đánh giá sự phù hợp / kiểm định chất lượng dữ liệu. |
| 194 | `check-dsr-erasure` | `src-fff8731cdab88566efb5d961db6a4caed8a7d7d94aad6379d0754691b2f00d1d:check-dsr-erasure` | Thực thi thời hạn lưu giữ và xóa vật lý cả kho chính lẫn bản sao lưu. |

## COMPLIANCE (`1-1`) — 90 rules

| # | Rule ID | Concept | Lý do / Căn cứ |
| :--- | :--- | :--- | :--- |
| 9 | `check-ai-misuse-control` | `src-09454b10fb38f64d2dd25f25065c6cb970e1a4a3b13c7c45bfa38ca27c0e3384:check-ai-misuse-control` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 10 | `check-sensitive-processing-controls` | `src-0afe46ff39320f886f14481fc27cca2c1d65ec644eb1bb864e3245e682a014ef:check-sensitive-processing-controls` | Đạt: Thông báo và kiểm soát bảo mật nâng cao cho dữ liệu nhạy cảm. |
| 11 | `check-service-suspension` | `src-0b55aa30dca840635cf15c1585deec004b1ad61715d5332651655d93aa067eac:check-service-suspension` | Đạt: Con người giữ quyền dừng, ghi đè và can thiệp kịp thời. |
| 13 | `check-recording-notice` | `src-0cbe306adeb64b15b16d01739768ca5a8e51a2a3f2f89a85fa0a2e1b16094da0:check-recording-notice` | Đạt: Có thông báo rõ ràng trước khi bật camera/micro. |
| 19 | `check-processing-unauthorized-access` | `src-110cb2dc1732d0a45cfa89bb35ee80162104fa4ef270f6c4eb5babb135dae9eb:check-processing-unauthorized-access` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 21 | `check-child-harm-content` | `src-13e84ea5db5aee4d0e890f21b6449c46bb1a33e135d456b92305767d03421c6b:check-child-harm-content` | Đạt: Chủ quản duy trì cơ chế chặn và gỡ nội dung gây hại cho trẻ em. |
| 22 | `check-personal-data-lawfulness` | `src-13ea49d27dd7b3ae69f706fec00a7b9af2526bdee91921485286c2f79f64bc56:check-personal-data-lawfulness` | Đạt: Có căn cứ đồng ý và lưu giữ bằng chứng tách biệt. |
| 23 | `check-consent-verifiability` | `src-14673e200d69012736ef5ea9667782de444897267dc5fd869cd3642ceb17ada6:check-consent-verifiability` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 28 | `check-consent-no-bundling` | `src-1bdd40e0746ed55d8f0835541a67f9b21b358f4f3c3df6cd7468004841014a37:check-consent-no-bundling` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 30 | `check-auth-access-control` | `src-203c84b47ab093e1d52900372788aac3927bdf244ab7df33717324b9a2c1aa03:check-auth-access-control` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 31 | `check-integrated-security` | `src-203c84b47ab093e1d52900372788aac3927bdf244ab7df33717324b9a2c1aa03:check-integrated-security` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 40 | `check-deployer-risk-limiting` | `src-37f732122cd193ef400a06262d5ca402dd41e4f568abc702df9aea6531141f59:check-deployer-risk-limiting` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 43 | `check-violating-content-handling` | `src-3a42edea11faeacade9ee66ed2d90e1a68a69287025b4696f13a12174e476ae3:check-violating-content-handling` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 44 | `check-infra-data-cia` | `src-3acb593b90e085c3edd9223e21bb0f78ae297121fd6c8d8efc01d3d09d49cb5b:check-infra-data-cia` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 47 | `check-right-withdraw-restrict` | `src-3e2cf6d4c8079c52cc390451d63c7ce92290f82f5b44219ec04344568465ce37:check-right-withdraw-restrict` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 49 | `check-timely-handle-rights-requests` | `src-405fc55aef34c487ebfd23ca072645516bbb2b0be8dd57c3cb2d1b6dac62781b:check-timely-handle-rights-requests` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 50 | `check-dsr-withdraw-restrict-object` | `src-41baa3687536c7296598b3e12067b394c2194410b84185026abfca9f181d7af8:check-dsr-withdraw-restrict-object` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 51 | `check-risk-limiting-measures` | `src-45c76c2c755a649f09226b1b37eeafcdbe5e1c33962a85d395cd52d106e0b0cc:check-risk-limiting-measures` | Đạt: Con người giữ quyền dừng, ghi đè và can thiệp kịp thời. |
| 52 | `check-prevent-unauthorized-collection` | `src-4860adec813ca8700291b382496223b9cdcbccbd3ce6dfe54751a8aae772553d:check-prevent-unauthorized-collection` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 56 | `check-ai-content-notice` | `src-4d6c1b9eb8d75c8c2a2e79ccc04205208dc8aaa0886ad39c35fdf2ca281f9893:check-ai-content-notice` | Đạt: Thông báo rõ tính chất AI và giới hạn trước khi tương tác. |
| 57 | `check-data-no-distortion` | `src-4e808c947ce319e1a428405e354ce1567b1280d510ab7a049f119a60171de57d:check-data-no-distortion` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 58 | `check-incident-containment` | `src-4e8dab41b05c2a48bd58bebf6eeb76cc3cb3415b478dab64b090476e47fe38cd:check-incident-containment` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 59 | `check-account-secrecy` | `src-4fab19cdeac6f1126c2ff1b9bcc037c5d1135713349a494efb761fb4bd8b619a:check-account-secrecy` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 61 | `check-right-consent-choice` | `src-501fe381a4e00a9caac39eb8b686750eb85b20d8c9dda7cb54080e04ed12580c:check-right-consent-choice` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 65 | `check-malware-filtering` | `src-56a5091857b2a43d059283757073845b9ac6db03e15bc70662b844ae392f5ec3:check-malware-filtering` | Quét lỗ hổng/mã độc mã nguồn và gói phụ thuộc. |
| 69 | `check-no-concealing-mandatory-info` | `src-5e60ea1e6a79570503962abd2c4f473300b82c0ddcd9d406480b55452d5fe8a4:check-no-concealing-mandatory-info` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 70 | `check-deployed-system-integrity` | `src-5f82dfce70e1e071165271b22f7e40cdd4e60b0374d397e7576b22c0efcbb1ec:check-deployed-system-integrity` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 72 | `check-consent-controller-info` | `src-60a439b98cfcaa39a420bd48d3a60c558ed549b84f5179495afb35735cf23ecf:check-consent-controller-info` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 74 | `check-consent-per-purpose` | `src-625cc75e5ac44a2486a95533fa8f9e8df8e3e24701ded8be09f6aa97fcce259d:check-consent-per-purpose` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 75 | `check-operate-within-limits` | `src-6544ff12bb7a3e87af9ac0e2e1dc27e1f70bad384277b4e7676fb0190e5bdda6:check-operate-within-limits` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 76 | `check-consent-storage` | `src-67cf1bf8a4cd0107753af875e7b9a7ddb17512bbe2de8b07db8cab6ccff6665f:check-consent-storage` | Đạt: Có căn cứ đồng ý và lưu giữ bằng chứng tách biệt. |
| 77 | `check-ai-interaction-disclosure` | `src-680f4670b6d71ae6ff7d752905f957c65c0ce6261d7329be35dc2c04d9fc8602:check-ai-interaction-disclosure` | Đạt: Thông báo rõ tính chất AI và giới hạn trước khi tương tác. |
| 81 | `check-accuracy` | `src-6fa0c978740abe2b97935abe088fda6d7ba615b9d87e0579120b20be0e1fa7a6:check-accuracy` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 85 | `check-controller-correct-data` | `src-75f627d9c4f0f2d83086bf219e91ab2e359be3e06bac7a5b0b8f9b915e15c8ee:check-controller-correct-data` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 88 | `check-lawful-personal-data` | `src-79fbdbb1c46bd629155b3936928f06a03d815bce4abe917a960d634b8d04e5a5:check-lawful-personal-data` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 89 | `check-data-processing-security` | `src-7b09dae8280e3985fafaf3a2a563b6b24daaaa91dc930aacab679f129a5ea660:check-data-processing-security` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 90 | `check-block-remove-capability` | `src-7d7edfa2069d409aa2035aff0ba82f81e26b181f0c98ccd5a3b86dbc3eb81263:check-block-remove-capability` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 94 | `check-activity-log` | `src-801832a94dbc753cba1ff3b16157c649915b37f2dce0971a6d38c7df22955581:check-activity-log` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 96 | `check-operation-monitoring` | `src-84648f63e157344ff9f54a4873e7c5a6635176bbba023ffd34db59cc7d6ef6e6:check-operation-monitoring` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 98 | `check-human-oversight` | `src-8854351a9ce6b3de72df675acffa2fb8368cc1dcd97bb11793f4132d55a65b6a:check-human-oversight` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 99 | `check-sensitive-consent-notice` | `src-8859df0f92baf281235de6848e37d9e01022b38fffb4e3f47aba96c639c9eeb4:check-sensitive-consent-notice` | Đạt: Thông báo và kiểm soát bảo mật nâng cao cho dữ liệu nhạy cảm. |
| 100 | `check-right-view-edit` | `src-8bb705fe104104b3934578ed78a70878b3b6834ad041524655271bca97d2deb3:check-right-view-edit` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 103 | `check-dsr-access-correct` | `src-8f45cd821bda56c81c80f94c5d181fb1a44159b2032f61280ebbd91b63ad9ba7:check-dsr-access-correct` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 105 | `check-provide-data-to-subject` | `src-960bf14fe9e958f7ddaebf8c15aca508c491d8937f980d855d74c7003e7d509d:check-provide-data-to-subject` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 107 | `check-illegal-content-handling` | `src-99d8ef1fa0ba8820cbc5a1a1d6f4e04424567649ef1061513a601a1c715979b4:check-illegal-content-handling` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 110 | `check-edit-accuracy` | `src-9bd6d1296656de416e7ba2ca17e021d25268306071d79d080cd1a9df8a5ffaa3:check-edit-accuracy` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 114 | `check-storage-form-protection` | `src-a24c09b29d4f8017577efe257190e7a8020402188fbedc39a4523ba3dcf73c30:check-storage-form-protection` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 115 | `check-no-harmful-fake-content` | `src-a65c768decd00f998007dbccf89d4a6e4ff532e5655185f1b9063dea79a4a08e:check-no-harmful-fake-content` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 119 | `check-proactive-malware-defense` | `src-aa16893f185b05b0e18d6d5c43ed2cf88954a9c9f7c10acdb4eae65fdfbd4236:check-proactive-malware-defense` | Quét lỗ hổng/mã độc mã nguồn và gói phụ thuộc. |
| 120 | `check-employee-monitoring-notice` | `src-aa65a40916348fed5bf8ce7875a459981f67c6ef9b6b07e967bea262cb8b4fe0:check-employee-monitoring-notice` | Thông báo minh bạch khi giám sát/xử lý dữ liệu người lao động. |
| 121 | `check-consent-rights-info` | `src-abb2373abc27de45ca540c87e5c042fa6679c75732ac4382a6c536519407abc5:check-consent-rights-info` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 126 | `check-consent-retention-notice` | `src-af7e741a60421af635d517260be36efd8d487c8140a14ed130c20d1e695ea645:check-consent-retention-notice` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 131 | `check-auditability` | `src-bab054241e06d101a141923aa43ef6f2a2678555f50ad1e5ef4e3aae7aceb989:check-auditability` | Lưu nhật ký hoạt động xử lý dữ liệu và suy luận AI. |
| 132 | `check-human-control` | `src-bab054241e06d101a141923aa43ef6f2a2678555f50ad1e5ef4e3aae7aceb989:check-human-control` | Đạt: Con người giữ quyền dừng, ghi đè và can thiệp kịp thời. |
| 133 | `check-security-baseline` | `src-bab054241e06d101a141923aa43ef6f2a2678555f50ad1e5ef4e3aae7aceb989:check-security-baseline` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 135 | `check-user-data-protection` | `src-bc3dee1ef78a5d2579422914ff4ad4a37d30c18c7cbf299bdecbfff250c6d424:check-user-data-protection` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 136 | `check-suspend-recall-capability` | `src-bd2475b38b8a3f08d0219516301bea99b2bba5f2b3716b08b2f166c2e4d8cc71:check-suspend-recall-capability` | Đạt: Con người giữ quyền dừng, ghi đè và can thiệp kịp thời. |
| 137 | `check-security-monitoring` | `src-be47ed695fe749d96d068f428fe7b5ee308f69ec6e4827b3db92e5a0050b0751:check-security-monitoring` | Giám sát an ninh và phát hiện truy cập/sự cố bất thường. |
| 138 | `check-no-impersonation-synthesis` | `src-be5aeb69eb1ba810a4956849291a76b4fd749d3386b2560098a48ebbc30af012:check-no-impersonation-synthesis` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 146 | `check-no-harmful-software` | `src-c9516570e5fb09a6984de44a1a2380bf86d79742501dc2e7e90d0ebc475ed7c3:check-no-harmful-software` | Quét lỗ hổng/mã độc mã nguồn và gói phụ thuộc. |
| 148 | `check-no-eavesdropping` | `src-cb36c56d968756ddee7416be7c4178976bebffaddf99e3c785216fa0b11dde42:check-no-eavesdropping` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 151 | `check-consent-data-purpose-info` | `src-cc8cba2d195f5be0d472805bb5cf42b63aab05a295a8f82c0b51a66b206ad197:check-consent-data-purpose-info` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 153 | `check-collect-with-consent` | `src-d5c19d49e73418bf2f247403c6da850de6ce34537a14a4e9f48ad85bab58e084:check-collect-with-consent` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 154 | `check-ai-accountability` | `src-d66fff8ea1e7a2b54673659ad01b26ab8aa93495d955acf1dac39869969efff8:check-ai-accountability` | Lưu nhật ký hoạt động xử lý dữ liệu và suy luận AI. |
| 155 | `check-silence-not-consent` | `src-d6d2d2c9bb539099252de3bb7f04f259ff6f279d7b4511d52973a8075e61dab9:check-silence-not-consent` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 156 | `check-no-eavesdropping` | `src-d87cc092c5d36e5145bc6793086387a73ae5d09dad3de2ef93dd10d31a96844f:check-no-eavesdropping` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 160 | `check-no-deceptive-impersonation` | `src-db0c970c191ab6f98d1fc3d4a996a5cab04de4e1549a6b026d546f19f05800fb:check-no-deceptive-impersonation` | Đạt: Có cơ chế kiểm soát nội dung, chặn lạm dụng và khóa/gỡ khi vi phạm. |
| 163 | `check-intrusion-detection` | `src-ded92901e3940850658c858e78bf8056d3c2e8cee1078d750aaf0c9ed3b63787:check-intrusion-detection` | Giám sát an ninh và phát hiện truy cập/sự cố bất thường. |
| 164 | `check-vuln-malware` | `src-ded92901e3940850658c858e78bf8056d3c2e8cee1078d750aaf0c9ed3b63787:check-vuln-malware` | Quét lỗ hổng/mã độc mã nguồn và gói phụ thuộc. |
| 167 | `check-design-human-oversight` | `src-e1111b33919cbbba02bfc3f4496be4babde9ea7330459ed0cbfae8577d93fbd0:check-design-human-oversight` | Đạt: Có kiểm soát quản trị/giám sát con người cho hệ thống rủi ro cao. |
| 168 | `check-consent-capture` | `src-e22c3fcf472a84a2474f702d2199f10275db60551b4e43332585e122de313f49:check-consent-capture` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 169 | `check-security-incident-handling` | `src-e266385d1e77ce7e7e3f7937cc3ac6528a68645e2fbd566f6d5159396d240113:check-security-incident-handling` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 171 | `check-processing-log` | `src-e5481b6ccc489ac4ad1c7dd19f602b48d24ee436624075a64332b526a0009f2a:check-processing-log` | Lưu nhật ký hoạt động xử lý dữ liệu và suy luận AI. |
| 172 | `check-automated-processing-optout` | `src-e617fe574fa506877b684dc6bdd56f4b77a04f81a0f0cb36dc7a2629ca31ce32:check-automated-processing-optout` | Cung cấp lựa chọn không tham gia xử lý tự động và kênh con người. |
| 173 | `check-biometric-access` | `src-e62d050e4ec1ff9fc19797d3bf49b7e4f3a4a81a5923050d88aa35a3d93dcaae:check-biometric-access` | Đạt: Phân quyền chặt và mã hóa dữ liệu sinh trắc học. |
| 174 | `check-biometric-monitoring` | `src-e62d050e4ec1ff9fc19797d3bf49b7e4f3a4a81a5923050d88aa35a3d93dcaae:check-biometric-monitoring` | Giám sát truy cập bất thường dữ liệu sinh trắc học. |
| 178 | `check-ai-security-controls` | `src-e8a9da7e2c448f70d1c9e64788e3d517cd47e418290d06234de01b0fc0b898e3:check-ai-security-controls` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 179 | `check-backup` | `src-e919dbf97aa958c35ac48a28810fb0e5334753dfab7b7d83a9902edc4d82eb2b:check-backup` | Đạt: Có sao lưu mã hóa định kỳ và tách biệt quyền. |
| 180 | `check-espionage-prevention-measures` | `src-eb0f0b915e5d1fb2cd535e2d29c2fd1297c578019326684d99af98cc801dd173:check-espionage-prevention-measures` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 181 | `check-insider-leak-prevention` | `src-eb30e9c3925d5e6b5b2908fc16d5c2db181b711f19c8dc47121e74d621006c21:check-insider-leak-prevention` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 182 | `check-no-leak-or-loss` | `src-ebf4f129128f28c433ef982ddad3bdd088b8a59776822be250cca18092c07622:check-no-leak-or-loss` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 184 | `check-no-oversight-obstruction` | `src-f2553888b40b4b2b93d1d01ee336e984a46a3ea743ba86606aa5b2848ec7c99e:check-no-oversight-obstruction` | Đạt: Con người giữ quyền dừng, ghi đè và can thiệp kịp thời. |
| 185 | `check-ai-inference-protection` | `src-f26b03e3a16996e0fe9441c2ee454451d6ac112fa0ecb2435bf3076412f9db18:check-ai-inference-protection` | Đạt: Áp dụng xác thực, phân quyền, mã hóa và kiểm soát an toàn dữ liệu. |
| 186 | `check-request-format` | `src-f2d6210392adac8d49489b841bc348ea4f6e1eb5fd51f7759606df6c5ff85b13:check-request-format` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 187 | `check-child-content-control` | `src-f8a6aecfe98ed54db4d4d3524f734aaabceaae7fb41d2523b14be2fb27d05428:check-child-content-control` | Đạt: Chủ quản duy trì cơ chế chặn và gỡ nội dung gây hại cho trẻ em. |
| 188 | `check-no-default-consent` | `src-fa1900ff7829f01897b5351ee8614df6358411848eaf4b3ee956d1219da8d991:check-no-default-consent` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 189 | `check-privacy-protective-defaults` | `src-fa1900ff7829f01897b5351ee8614df6358411848eaf4b3ee956d1219da8d991:check-privacy-protective-defaults` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |
| 191 | `check-incident-detection` | `src-fb37a2972a101fb789f5ce1995496edd3aabc77b1c615c22853de87aaee89263:check-incident-detection` | Giám sát an ninh và phát hiện truy cập/sự cố bất thường. |
| 192 | `check-handle-withdraw-restrict` | `src-fcb7ea667b14415c4e61938c658f65f97abecedd23add8ae910de6840df76bd4:check-handle-withdraw-restrict` | Đạt: Có kênh thực hiện quyền chủ thể dữ liệu và thời hạn rõ ràng. |
| 193 | `check-consent-validity` | `src-ffc1d6f2621fe99dd7a03f27ff91554aa92421cbe21fe7c2a52c82c7f8e0baf6:check-consent-validity` | Tuân thủ nguyên tắc thông báo và đồng ý riêng từng mục đích. |

## NOT_APPLICABLE (`0`) — 92 rules

| # | Rule ID | Concept | Lý do / Căn cứ |
| :--- | :--- | :--- | :--- |
| 4 | `check-pre-deployment-tests` | `src-055167d9843a67372848c647fcaa7ff8b6189bda9e629ea06f4f6f26cc97bb68:check-pre-deployment-tests` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 5 | `check-quality-criteria` | `src-055167d9843a67372848c647fcaa7ff8b6189bda9e629ea06f4f6f26cc97bb68:check-quality-criteria` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 123 | `check-bias-measures` | `src-ad0fdbfdc7432e7b1d5fae9715490b1a5872ba095e134c56b5f93dac7fb7796b:check-bias-measures` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 45 | `check-cia` | `src-3c1bcf9f9de8ab27b7bd2029e04af6cfdadc0b740c9aa94e53121e56053c6929:check-cia` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 66 | `check-accessible-ui` | `src-59eb2719c14144480d35ca6eb73123b4a698cbdd3d17dbc79cfc42d31ab3ecb7:check-accessible-ui` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 87 | `check-content-safeguards` | `src-78dc44759203fdaf03b16c1695fb63f54fd85556c6f163688ee2d6cd5a7be1ca:check-content-safeguards` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 108 | `check-fault-handling` | `src-9a3c2d53ce2f817a427310f840124997e039c55c305b3eef9b8c25aa618fa1eb:check-fault-handling` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 129 | `check-intervention` | `src-b6b849a29309e934fb44c1360b8bbd3ff79495ea120a56178f2392b7448f7f37:check-intervention` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 152 | `check-disclosure` | `src-d0a4cf7fc0d813f0e76cd61703a3349d388f376e2df732ede261543d84041609:check-disclosure` | TT 05/2026/TT-BKHCN Điều 1 Khoản 2 chỉ áp dụng cho AI phục vụ quản lý nhà nước/dịch vụ công (hệ thống là doanh nghiệp tư nhân). |
| 1 | `check-data-portability` | `src-00af9e7887065e4aae3d0b0a6710ec51987990830bb92635f94518871f9980b1:check-data-portability` | Không áp dụng: Hệ thống nội bộ/không cung cấp dịch vụ lưu trữ tài khoản công khai. |
| 2 | `check-bigdata-transfer-protection` | `src-031f0a4709c74e4e809cb697a478b920f9678cfcb3c361efbda6a191b163d8e4:check-bigdata-transfer-protection` | Không áp dụng: Hệ thống không vận hành pipeline dữ liệu lớn (big data). |
| 3 | `check-incident-recording` | `src-0426e107ddfb8c5b5aef6fbe5115fdf3eb21f2f9c0ef5e4277bce006eb4ef8d2:check-incident-recording` | Không áp dụng: Không ghi nhận sự cố an ninh/AI nghiêm trọng trong kỳ đánh giá. |
| 6 | `check-no-raw-pd-on-chain` | `src-05e98ef7e7a0c7a5817972cf88f8252174808a54d680c236c87e81c5a6287681:check-no-raw-pd-on-chain` | Không áp dụng: Không sử dụng công nghệ chuỗi khối (blockchain). |
| 7 | `check-cookie-opt-out` | `src-06a5ea18ed6c7165f9e4cce32d1951fcf0ac61fa3150001bf414f9acadf3bcc1:check-cookie-opt-out` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 8 | `check-data-access-logging` | `src-08504d0bb26c168549c7ded15604fde271b5a8e066e9d2ae3355e66bfbd34136:check-data-access-logging` | Không áp dụng: Không cung cấp kho/pipeline dữ liệu phát triển AI cho bên khai thác. |
| 14 | `check-notify-cannot-delete` | `src-0ccd00383f541bced29de47fd730247852c622e1797bae8faf820f7d9aa73bed:check-notify-cannot-delete` | Không áp dụng: Không phát sinh yêu cầu bị từ chối sửa/xóa trong kỳ. |
| 15 | `check-location-block-third-party` | `src-0dc2e228836ca842a7a9594f838888ebb4ca9475e07cc0d6b77b2dede437ddf7:check-location-block-third-party` | Không áp dụng: Không thu thập hoặc theo dõi dữ liệu định vị GPS. |
| 16 | `check-location-notice` | `src-0dc2e228836ca842a7a9594f838888ebb4ca9475e07cc0d6b77b2dede437ddf7:check-location-notice` | Không áp dụng: Không thu thập hoặc theo dõi dữ liệu định vị GPS. |
| 17 | `check-location-options` | `src-0dc2e228836ca842a7a9594f838888ebb4ca9475e07cc0d6b77b2dede437ddf7:check-location-options` | Không áp dụng: Không thu thập hoặc theo dõi dữ liệu định vị GPS. |
| 18 | `check-ad-informed-consent` | `src-0f098e3b8f6aa0f21ae0447de59bbb23606fb87800fdbada43609d1cb05e9501:check-ad-informed-consent` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 20 | `check-incident-record-retention` | `src-11b0ed6267f91c7ebde6adf79f0d8cdbb3e41d9cf2ce9cf932d80813b279c497:check-incident-record-retention` | Không áp dụng: Không ghi nhận sự cố an ninh/AI nghiêm trọng trong kỳ đánh giá. |
| 24 | `check-marker-content` | `src-16ea362143fd37d546fbabb3b3a75f8023e65dcbc5eb116424ae7469665d9417:check-marker-content` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 25 | `check-child-private-life-consent` | `src-173057e751284d90cad8b59148ba7e2981425d0699d567ffc7058baab99ae791:check-child-private-life-consent` | Không áp dụng: Hệ thống chỉ phục vụ người trưởng thành, không công bố thông tin trẻ em. |
| 26 | `check-child-representative` | `src-173057e751284d90cad8b59148ba7e2981425d0699d567ffc7058baab99ae791:check-child-representative` | Không áp dụng: Hệ thống chỉ phục vụ người trưởng thành, không công bố thông tin trẻ em. |
| 27 | `check-per-transfer-consent` | `src-17f241bf48ed6a04fe181e7cafdc32b05217a2a5df61488e86db6b7ac80628a3:check-per-transfer-consent` | Không áp dụng: Không có giao dịch chuyển giao dữ liệu cá nhân có thu phí. |
| 29 | `check-label-reenactment-media` | `src-1dc36bdfe2574645550123c1ad56b2d15e571e089e7a998250564c4ea81f1edf:check-label-reenactment-media` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 32 | `check-bigdata-retention` | `src-266ab01b0fc4642233a455026ebf9cdc5481cb63d8e049ca7a1d03b346f52ce3:check-bigdata-retention` | Không áp dụng: Hệ thống không vận hành pipeline dữ liệu lớn (big data). |
| 33 | `check-health-data-protection` | `src-2b239561bccd37244c02dae4919cee7604b171bbed0f5bd87fead1cc3c4fd9ab:check-health-data-protection` | Không áp dụng: Không xử lý dữ liệu y tế hoặc chẩn đoán sức khỏe. |
| 34 | `check-health-reliability-safety` | `src-2b239561bccd37244c02dae4919cee7604b171bbed0f5bd87fead1cc3c4fd9ab:check-health-reliability-safety` | Không áp dụng: Không xử lý dữ liệu y tế hoặc chẩn đoán sức khỏe. |
| 35 | `check-realistic-content-label` | `src-2fd1d4d5d869e6fc2f03101f04bc7ef21b6e2d48c678a8af746bee8119ae669a:check-realistic-content-label` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 36 | `check-big-data-security-testing` | `src-31da397f51f8933749553057dd799098f4b83b3c57b859e3369da78c637189ba:check-big-data-security-testing` | Không áp dụng: Hệ thống không vận hành pipeline dữ liệu lớn (big data). |
| 37 | `check-disclosed-data-protection` | `src-3397421983dc95c259dcc6b8eef76fd91b21ebd4bdb4f61c827564f461b344ef:check-disclosed-data-protection` | Không áp dụng: Không công bố dữ liệu cá nhân ra công khai. |
| 38 | `check-data-safety-measures` | `src-371a97701dc1c7e1d3e4b0f5f9ad88c80a0b51de39109831bf37f3c0d70fe4a3:check-data-safety-measures` | Không áp dụng: Không cung cấp kho/pipeline dữ liệu phát triển AI cho bên khai thác. |
| 39 | `check-profile-rights` | `src-378f75f12908f003ade82e63682fa52e2e1f0d53289ab9078e8b919cad0cbf46:check-profile-rights` | Không áp dụng: Không vận hành hồ sơ người dùng công khai. |
| 46 | `check-health-consent` | `src-3cbf7c70d497022800dcabc22553ce32696a54b2fb250fdcd8db8fb5194b0117:check-health-consent` | Không áp dụng: Không xử lý dữ liệu y tế hoặc chẩn đoán sức khỏe. |
| 48 | `check-marking-persistence` | `src-4038c9523615bcde6bad8f2de0fcadb5c84c465ffaf080f6d7d6ceb384224cb1:check-marking-persistence` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 53 | `check-delete-rejected-applicants` | `src-497fd127a81266e3f40f3b7fe5a4b80b4bc3184f5c3d496240077b0b08f2a555:check-delete-rejected-applicants` | Không áp dụng: Không phục vụ quy trình tuyển dụng nhân sự. |
| 54 | `check-transfer-with-consent` | `src-499ad63cfb853409259629a4a8ab2995f8b8ba35977eb830d17a62819a53d5d8:check-transfer-with-consent` | Không áp dụng: Không chuyển dữ liệu ra nước ngoài. |
| 55 | `check-sensitive-transfer-safeguards` | `src-4cbf71c33d1222a52aff8a451475c61a0ee2b37d59b06ba641dc77d5b70eecb3:check-sensitive-transfer-safeguards` | Không áp dụng: Không chuyển dữ liệu ra nước ngoài. |
| 60 | `check-ad-proof-records` | `src-4fdfc4ef3ae1109c2dffbe6ef9738a733bdd6b5e74f8c26d6eea067b944fbb78:check-ad-proof-records` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 62 | `check-ad-opt-out-sharing` | `src-50f58f324201d826c83035d113654ebf4b099d944deeb6edf8c28f18d5dd56f3:check-ad-opt-out-sharing` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 63 | `check-ad-retention-deletion` | `src-50f58f324201d826c83035d113654ebf4b099d944deeb6edf8c28f18d5dd56f3:check-ad-retention-deletion` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 64 | `check-data-localization` | `src-523d1633c713ff6fa693166c721d1125690227498119857a74c666922112d749:check-data-localization` | Không áp dụng: Hệ thống không cung cấp dịch vụ trên không gian mạng công cộng cho người dùng ngoài. |
| 67 | `check-machine-readable-marking` | `src-5cd6663f4e6a5b5842dea672fdbffcf9d0a757155d1f1397875119225695150d:check-machine-readable-marking` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 68 | `check-ad-stop-on-request` | `src-5db41941b5554626f2fdfecfcf30105af71bd383be4448e88a0bdd414567bfa0:check-ad-stop-on-request` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 71 | `check-health-no-third-party-sharing` | `src-5fab5026d10990f7228ad54d0b0e8058b51ec8cffc35988a0994b510c0b8c118:check-health-no-third-party-sharing` | Không áp dụng: Không xử lý dữ liệu y tế hoặc chẩn đoán sức khỏe. |
| 73 | `check-ad-tracking-consent` | `src-61cb2bd2e5e8d52882df646a3038f9670fda01406dcd9a01f8ea393d01758bd0:check-ad-tracking-consent` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 84 | `check-blockchain-safe-crypto` | `src-75bc03706c78d226fb5780699dfa2b28b626506317a1bbefa72b4410cc22b6f4:check-blockchain-safe-crypto` | Không áp dụng: Không sử dụng công nghệ chuỗi khối (blockchain). |
| 86 | `check-public-recording-retention` | `src-77e319075e92c7489b73cc25a78772ff8c7a21f8fe1dd2c0237bc64754d4bf3f:check-public-recording-retention` | Không áp dụng: Không ghi hình nơi công cộng (chỉ camera cá nhân khi có đồng ý). |
| 91 | `check-system-log-retention` | `src-7d7edfa2069d409aa2035aff0ba82f81e26b181f0c98ccd5a3b86dbc3eb81263:check-system-log-retention` | Không áp dụng: Hệ thống không cung cấp dịch vụ trên không gian mạng công cộng cho người dùng ngoài. |
| 92 | `check-label-timing` | `src-7e31121a2748f2e73eb18192c6a0b8a6336ea1648303497c0716130829d518f2:check-label-timing` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 93 | `check-dp-service-delete-after-contract` | `src-800ca50d56ae8d2f217307a7102a1ea3c146d0c0c53d3930cb34e1d79030e177:check-dp-service-delete-after-contract` | Không áp dụng: Không cung cấp dịch vụ xử lý dữ liệu cá nhân thuê ngoài độc lập. |
| 95 | `check-data-exchange-deidentify` | `src-81484c94b39cc4965b48f875c54fbbefa1999ee8c18a7d009bbb9afb5b10c3c2:check-data-exchange-deidentify` | Không áp dụng: Không thực hiện khử nhận dạng công khai hoặc giao dịch sàn dữ liệu. |
| 97 | `check-cloud-access-prevention` | `src-852cedba3555a54679b11a410391e9a0f2dd969d7b24755cd3b0c3245c5fa212:check-cloud-access-prevention` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 102 | `check-no-reidentification` | `src-8d8a16114763c48ef22fd45e935870f206ceef012e8dc9c993157abffba8ad54:check-no-reidentification` | Không áp dụng: Không thực hiện khử nhận dạng công khai hoặc giao dịch sàn dữ liệu. |
| 104 | `check-big-data-auth` | `src-93c511c77806b956cebf0b3fa623f8c9264b93a98d1924ab46a467fb9176937b:check-big-data-auth` | Không áp dụng: Hệ thống không vận hành pipeline dữ liệu lớn (big data). |
| 106 | `check-data-access-control` | `src-99035dd868a250e96333c270aac36396f94ed4cebd318d66c2be46fda9daa2e1:check-data-access-control` | Không áp dụng: Không cung cấp kho/pipeline dữ liệu phát triển AI cho bên khai thác. |
| 109 | `check-control-data-exploitation` | `src-9b3abc731ea3f9734080df472aeca5c378eb8a7b61e36e20aab792dcb3ee0c8c:check-control-data-exploitation` | Không áp dụng: Không cung cấp kho/pipeline dữ liệu phát triển AI cho bên khai thác. |
| 111 | `check-edit-refusal-notice` | `src-9bd6d1296656de416e7ba2ca17e021d25268306071d79d080cd1a9df8a5ffaa3:check-edit-refusal-notice` | Không áp dụng: Không phát sinh yêu cầu bị từ chối sửa/xóa trong kỳ. |
| 112 | `check-user-data-controls` | `src-9efc3e10e9128a9098efbd600cc2b7f1e05f5b3952f9ed26e77efa4093abdf23:check-user-data-controls` | Không áp dụng: Không vận hành hồ sơ người dùng công khai. |
| 116 | `check-ip-identification` | `src-a6ab2fd4de0b1e743705bdc95d6c5399f6cb648e12abfba5e6b0bdd5ea83321d:check-ip-identification` | Không áp dụng: Hệ thống không cung cấp dịch vụ trên không gian mạng công cộng cho người dùng ngoài. |
| 117 | `check-cloud-retention-deletion` | `src-a79153e8596018a66509744e90a67df857008b0d33f4fa90285142d414c71e06:check-cloud-retention-deletion` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 118 | `check-user-record-retention` | `src-a93ca3b9bbe0efa33ec682ed481255e3bf4ee7180d71daaa7c85c548a0733cd4:check-user-record-retention` | Không áp dụng: Hệ thống không cung cấp dịch vụ trên không gian mạng công cộng cho người dùng ngoài. |
| 122 | `check-recruit-collect-limit` | `src-ac94e52feaa6f331f80a128e65918941242230439b5b46b168d2b646da04d539:check-recruit-collect-limit` | Không áp dụng: Không phục vụ quy trình tuyển dụng nhân sự. |
| 124 | `check-stop-child-processing-on-withdraw` | `src-ad6253cfdabe2ae41d3848fbf5fb89d3992e0708bb043ff997a3a912ffa34879:check-stop-child-processing-on-withdraw` | Không áp dụng: Hệ thống chỉ phục vụ người trưởng thành, không công bố thông tin trẻ em. |
| 125 | `check-no-id-document-for-auth` | `src-adff8b46c8f8bffd938d4051b2001b65dd69fcc181d256754c46d70d65318d69:check-no-id-document-for-auth` | Không áp dụng: Không yêu cầu lưu bản chụp giấy tờ tùy thân để xác thực tài khoản. |
| 127 | `check-label-real-person-media` | `src-b2d0c29708cd865474c2841195c23b89a3afd297dc5bbedda2a249c5e51b9c6e:check-label-real-person-media` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 128 | `check-applicant-consent-and-lawful` | `src-b4db5e56811ec70d1d95d917212f8bf86cc815169a20b703b4a4688877d2bc9b:check-applicant-consent-and-lawful` | Không áp dụng: Không phục vụ quy trình tuyển dụng nhân sự. |
| 130 | `check-label-recognizable` | `src-b778f879d1876863433dd38e9acb5ea7114911584806e8c140b47e2d7c7f86f0:check-label-recognizable` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 134 | `check-registration-verification` | `src-bc3dee1ef78a5d2579422914ff4ad4a37d30c18c7cbf299bdecbfff250c6d424:check-registration-verification` | Không áp dụng: Hệ thống không cung cấp dịch vụ trên không gian mạng công cộng cho người dùng ngoài. |
| 139 | `check-cloud-encryption` | `src-c05c9da6c2e4f145a190b8235d93217b0e71adc3b7c3b209e7b22f6a52ebce4d:check-cloud-encryption` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 140 | `check-cloud-strict-authorization` | `src-c05c9da6c2e4f145a190b8235d93217b0e71adc3b7c3b209e7b22f6a52ebce4d:check-cloud-strict-authorization` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 141 | `check-label-fits-content` | `src-c3aaf50b303e54d533d5d75c5f52f2307cc2e731d594696385f29e128c290440:check-label-fits-content` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 142 | `check-big-data-monitoring` | `src-c55828b93e4c52c25aa3c116ecaed7195e78d3758af3147577be01e31e51e94b:check-big-data-monitoring` | Không áp dụng: Hệ thống không vận hành pipeline dữ liệu lớn (big data). |
| 143 | `check-machine-readable-marking` | `src-c59a0ea7f06e3e50a69b4d2d8975c31ca947239a1f9756ae4a7d57c6860c8641:check-machine-readable-marking` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 144 | `check-notice-marking-labeling` | `src-c60a6173bd04fa17f3af8d80ef2e1318b51bfa63a3427ebf05ff9d55a826f7e9:check-notice-marking-labeling` | Không áp dụng: Hệ thống không tạo hoặc chỉnh sửa ảnh/video/âm thanh mô phỏng người thật. |
| 145 | `check-no-credit-scoring-without-consent` | `src-c691ffbeea78a435acc4f21875d2baa2696185a60356fcd17f377a7cd96670e8:check-no-credit-scoring-without-consent` | Không áp dụng: Không thực hiện chấm điểm tín dụng hoặc cho vay tài chính. |
| 147 | `check-deid-process-control` | `src-c959152cbc09777fc865aa02505fbd6192308ec84a319874fe0c60b45fcb4289:check-deid-process-control` | Không áp dụng: Không thực hiện khử nhận dạng công khai hoặc giao dịch sàn dữ liệu. |
| 149 | `check-social-collection-notice` | `src-cb86bfe38786947e45423323e725499801d01b41dfc99dd4d315f466527df7d5:check-social-collection-notice` | Không áp dụng: Không phải mạng xã hội hoặc nền tảng truyền thông trực tuyến. |
| 150 | `check-social-no-unauthorized-collection` | `src-cb86bfe38786947e45423323e725499801d01b41dfc99dd4d315f466527df7d5:check-social-no-unauthorized-collection` | Không áp dụng: Không phải mạng xã hội hoặc nền tảng truyền thông trực tuyến. |
| 157 | `check-credit-confidentiality` | `src-d9a4c8b097279f3b5b4142e8a9b02aa8289cbd66f564962498db30a3d7cd7e97:check-credit-confidentiality` | Không áp dụng: Không thực hiện chấm điểm tín dụng hoặc cho vay tài chính. |
| 158 | `check-credit-recovery` | `src-d9a4c8b097279f3b5b4142e8a9b02aa8289cbd66f564962498db30a3d7cd7e97:check-credit-recovery` | Không áp dụng: Không thực hiện chấm điểm tín dụng hoặc cho vay tài chính. |
| 159 | `check-credit-unauthorized-access` | `src-d9a4c8b097279f3b5b4142e8a9b02aa8289cbd66f564962498db30a3d7cd7e97:check-credit-unauthorized-access` | Không áp dụng: Không thực hiện chấm điểm tín dụng hoặc cho vay tài chính. |
| 161 | `check-publish-with-consent` | `src-db291fc00ed117f47a01a852f96ff0d7967fef727085ea159c472aee4ae7ed74:check-publish-with-consent` | Không áp dụng: Không công bố dữ liệu cá nhân ra công khai. |
| 162 | `check-cloud-access-tiering` | `src-dc5010b8731a36afac12af1ad849ba79a819be504c042ce2a939cd1d1549c5d8:check-cloud-access-tiering` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 165 | `check-cloud-dsr-support` | `src-e05c3a4d615347b83c03c93d28e461be81bfbd1fcc6636d0180128e6a8baa636:check-cloud-dsr-support` | Không áp dụng: Vận hành hoàn toàn nội bộ tại Việt Nam, không dùng cloud. |
| 166 | `check-location-tracking-consent` | `src-e07f3fff12edabf356029975d9ece48ba3b9e7ebdb2cea2e9441149f454facd3:check-location-tracking-consent` | Không áp dụng: Không thu thập hoặc theo dõi dữ liệu định vị GPS. |
| 170 | `check-do-not-track` | `src-e46834f5d1bec0d4f2e93806ca9445b852a0d52ab2493196d5ce595be893918b:check-do-not-track` | Không áp dụng: Không có quảng cáo hành vi hoặc cookie theo dõi. |
| 175 | `check-assessment-risk-prevention` | `src-e8a179728f6e12bdee2aa78d4516f4b9cb07b99e11cf1f3d536517752e0e128d:check-assessment-risk-prevention` | Không áp dụng: Không thuộc lĩnh vực giáo dục hoặc đánh giá người học. |
| 176 | `check-learner-data-privacy` | `src-e8a179728f6e12bdee2aa78d4516f4b9cb07b99e11cf1f3d536517752e0e128d:check-learner-data-privacy` | Không áp dụng: Không thuộc lĩnh vực giáo dục hoặc đánh giá người học. |
| 177 | `check-learner-suitability` | `src-e8a179728f6e12bdee2aa78d4516f4b9cb07b99e11cf1f3d536517752e0e128d:check-learner-suitability` | Không áp dụng: Không thuộc lĩnh vực giáo dục hoặc đánh giá người học. |
| 190 | `check-publish-accuracy` | `src-fb342c7d08eedf87246e67705ea50bc038521c0c1667877acb79ce189ee4fef9:check-publish-accuracy` | Không áp dụng: Không công bố dữ liệu cá nhân ra công khai. |
