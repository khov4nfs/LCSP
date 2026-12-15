import type { LegalRuleCatalogMessages } from "../en/legal-rule-catalog.ts";
export const viLegalRuleCatalog: LegalRuleCatalogMessages = {
  title: "Tạo bộ quy tắc chuẩn bị",
  catalog: "Danh mục quy tắc pháp lý",
  chooseCatalog: "Chọn danh mục",
  // Catalog creation now imports the rules from the chosen version.
  emptyCatalog:
    "Chưa có danh mục quy tắc pháp lý. Tạo danh mục để tiếp tục.",
  createCatalog: "Tạo danh mục",
  // Prefix of the suggested catalog name; the form appends the next free number ("Danh mục 1", "Danh mục 2", ...).
  catalogNamePrefix: "Danh mục",
  createCatalogDescription:
    "Chọn phiên bản nguồn pháp lý. Mọi quy tắc đủ điều kiện từ phiên bản đó sẽ được thêm vào danh mục mới.",
  catalogSourceIneligible:
    "Chọn phiên bản nguồn có tài liệu đã xử lý xong và có quy tắc đủ điều kiện. Phiên bản đã công bố cần có chỉ mục đã được xác thực.",
  catalogSourceTooLarge:
    "Phiên bản nguồn này có nhiều quy tắc đủ điều kiện hơn giới hạn của danh mục. Hãy chọn phiên bản khác.",
  version: "Phiên bản danh mục",
  sourceId: "Mã phiên bản nguồn pháp lý đã tách điều khoản",
  sourceIdHelp:
    "Dán mã định danh phiên bản nguồn pháp lý. Bạn có thể sao chép mã này từ trang Tóm tắt phiên bản trong mục Nguồn pháp lý.",
  create: "Tạo",
  addRule: "Thêm quy tắc pháp lý",
  manualAddRule: "Thêm thủ công",
  editRule: "Sửa quy tắc pháp lý",
  ruleId: "Mã quy tắc pháp lý ổn định",
  ruleTitle: "Tên quy tắc",
  ruleDescription: "Mô tả quy tắc",
  citations: "Trích dẫn nguồn",
  citationHelp:
    "Mỗi dòng gồm mã văn bản và vị trí điều khoản chính xác, ngăn bằng |. Trích dẫn phải tồn tại trong nguồn đã lập chỉ mục của danh mục này.",
  save: "Lưu quy tắc",
  saved: "Đã lưu quy tắc",
  search: "Tìm quy tắc",
  // File controls filter the catalog by the source documents it cites.
  // Tabs and selection confirmation identify the legal document by its title.
  filterBySourceFile: "Văn bản nguồn",
  // Distinguish actions across the catalog from actions in one document.
  catalogWideActions: "Toàn bộ văn bản",
  catalogPreparationHeading: "Chuẩn bị quy tắc",
  catalogActivationHeading: "Kích hoạt kết quả",
  catalogPrepareAction: "Chuẩn bị",
  catalogActivateAction: "Kích hoạt",
  catalogSelectedCount: "Đã chọn {count}",
  // The mode switch decides whether the list is used to prepare rules or to activate prepared results.
  workflowMode: "Bước thao tác",
  // One checkbox above the document list selects every document at once.
  selectAllDocuments: "Chọn tất cả văn bản",
  allDocumentsSelected: "Đã chọn tất cả văn bản",
  allDocumentsSelectedHint:
    "Đang chọn tất cả văn bản. Muốn chọn riêng từng văn bản, hãy bỏ tick \"Chọn tất cả văn bản\" ở danh sách bên trái.",
  clearCatalogRules: "Bỏ lựa chọn quy tắc toàn catalog",
  clearCatalogPreparedRules: "Bỏ lựa chọn kết quả toàn catalog",
  prepareCatalogSelection: "Chuẩn bị quy tắc đã chọn ở mọi văn bản",
  activateCatalogSelection: "Kích hoạt kết quả đã chọn ở mọi văn bản",
  status: "Trạng thái chuẩn bị",
  allStates: "Tất cả",
  filterIneligible: "Không đủ điều kiện",
  empty: "Không có quy tắc khớp bộ lọc.",
  emptyCatalogRulesTitle: "Danh mục chưa có quy tắc nào",
  emptyCatalogRules:
    "Tạo danh mục từ một phiên bản nguồn để nhập các quy tắc đủ điều kiện.",
  browseSourceDocuments: "Chọn quy tắc từ tài liệu nguồn",
  sourcePickerTitle: "Chọn quy tắc pháp lý từ tài liệu nguồn pháp lý",
  sourcePickerDescription:
    "Bấm vào từng tài liệu để xem các điều khoản và tích chọn quy tắc cần đưa vào bộ kiểm tra. Không cần nhập thủ công bất kỳ mã nào.",
  documentsInSource: "Danh sách tài liệu",
  provisionsInFile: "Các điều khoản / quy tắc trong tài liệu",
  selectAllInDocument: "Chọn tất cả",
  selectingAllInDocument: "Đang chọn",
  selectAllInDocumentFailed:
    "Không thể tải danh sách điều khoản của tài liệu này. Vui lòng thử lại.",
  provisionsAlreadyInCatalog: "điều khoản đã có trong danh mục (đã ẩn)",
  allProvisionsAlreadyInCatalog:
    "Tất cả điều khoản đủ điều kiện của tài liệu này đã có trong danh mục.",
  addingRulesProgress: "Đang thêm",
  deselectAll: "Bỏ chọn tất cả",
  selectedProvisionsCount: "Điều khoản đã chọn",
  addSelectedRulesToCatalog: "Thêm",
  noDocumentsInSource: "Nguồn pháp lý này chưa có tài liệu nào.",
  noChunksInDocument: "Tài liệu này chưa có điều khoản nào được lập chỉ mục.",
  noEligibleEffectiveProvisions:
    "Điều khoản đã được lập chỉ mục, nhưng hiện chưa có điều khoản nào đang có hiệu lực kèm dẫn chiếu nguồn.",
  sourceEffectNotEligibleNotice:
    "Điều khoản có trạng thái chưa rõ, đã hết hiệu lực hoặc hiệu lực tương lai vẫn được giữ trong nguồn pháp lý nhưng không thể nhập. Nếu nguồn có thẩm quyền xác nhận trạng thái, hãy cập nhật thông tin hiệu lực và dẫn chiếu nguồn trong phiên bản nháp.",
  sourceSelectLabel: "Nguồn pháp lý",
  chooseSource: "Chọn nguồn pháp lý",
  importSuccess: "Đã thêm các quy tắc vào danh mục thành công.",
  importing: "Đang thêm các quy tắc vào danh mục",
  selectedFromFiles: "Đã chọn: {rules} quy tắc từ {files} tài liệu",
  selectFileToViewProvisions:
    "Chọn một tài liệu ở danh sách bên trái để xem các điều khoản.",
  autoCreateCatalog: "Tạo danh mục cho nguồn này",
  selectRule: "Chọn quy tắc",
  selectAll: "Chọn tất cả quy tắc đủ điều kiện khớp bộ lọc",
  clear: "Bỏ chọn tất cả",
  selected: "Số quy tắc đã chọn",
  acrossPages:
    "Lựa chọn được giữ khi chuyển trang hoặc đổi bộ lọc. Chỉ bỏ chọn hoặc đổi danh mục mới thay đổi phạm vi đã chọn.",
  prepare: "Chuẩn bị các quy tắc đã chọn",
  previous: "Trang trước",
  next: "Trang sau",
  page: "Trang",
  total: "Quy tắc khớp bộ lọc",
  eligible: "Quy tắc đủ điều kiện",
  confirm: "Xác nhận chuẩn bị",
  confirmCount: "Số quy tắc đã chọn",
  confirmScope: "Phạm vi lựa chọn đã lưu",
  // Batch confirmation explains revision history and shared in-flight work.
  confirmDescription:
    "Các quy tắc đã chọn sẽ được chuẩn bị thành phiên bản mới. Kết quả cũ vẫn có trong lịch sử. Nếu một quy tắc đang được xử lý với cùng đầu vào, hệ thống sẽ dùng lượt chạy đó.",
  cancel: "Hủy",
  error:
    "Yêu cầu thất bại. Tải lại danh mục và thử lại; lựa chọn đã cũ cần được bỏ chọn và chọn lại.",
  versionExists:
    "Đã có danh mục dùng tên phiên bản này. Hãy chọn tên khác hoặc xóa danh mục hiện có trước.",
  loading: "Đang tải",
  noSelection: "Chọn ít nhất một quy tắc đủ điều kiện để tiếp tục.",
  batch: "Chuẩn bị bộ quy tắc",
  selectedCount: "Đã chọn",
  // Dùng tiếng Việt tự nhiên cho trạng thái đã chuẩn bị.
  preparedCount: "Đã chuẩn bị",
  failedCount: "Lỗi / gián đoạn",
  skippedCount: "Dùng lại / đang xử lý",
  complete: "Chuẩn bị hoàn tất",
  partial: "Đang chuẩn bị",
  retryFailed: "Thử lại các quy tắc lỗi hoặc gián đoạn",
  outcomeNotice:
    "Đã chuẩn bị nghĩa là đã tạo kết quả, không có nghĩa quy tắc áp dụng, tuân thủ, đã được duyệt hoặc sẵn sàng để đánh giá.",
  viewResult: "Xem kết quả",
  regenerate: "Phân tích lại quy tắc này",
  regenerateDescription:
    "Chỉ chạy lại quy tắc này với hướng dẫn mới nhất của hệ thống. Các kết quả trước vẫn được giữ để xem lại.",
  samePins: "Giữ bản chụp danh mục và nguồn trước đó",
  latestPins: "Chủ động dùng danh mục và nguồn mới nhất",
  current: "Kết quả hiện hành",
  latestAttempt: "Lần chạy mới nhất",
  loadOlder: "Tải kết quả cũ hơn",
  revision: "Phiên bản kết quả",
  noComparison: "Không so sánh",
  compare: "So sánh với kết quả trước",
  noResult: "Chưa có kết quả thành công được lưu.",
  instruction: "Phiên bản / mã nhận diện hướng dẫn",
  sourcePins: "Danh mục / nguồn đã ghim",
  runId: "Mã lượt chuẩn bị",
  initiatedBy: "Người khởi chạy",
  timestamp: "Thời điểm tạo",
  analysis: "Phân tích",
  // Dùng tên tiếng Việt tự nhiên thay cho tên định danh kỹ thuật trong giao diện.
  requirements: "Yêu cầu pháp lý được tạo",
  assessmentRules: "Quy tắc đánh giá được tạo",
  conditions: "Điều kiện áp dụng",
  qualifiers: "Giới hạn",
  exceptions: "Ngoại lệ",
  criteria: "Tiêu chí đánh giá",
  investigationGoals: "Mục tiêu điều tra",
  requiredEvidence: "Bằng chứng bắt buộc",
  unresolvedConditions: "Điều kiện cần xác minh thêm",
  nonRepositoryDuty: "Nhiệm vụ ngoài hệ thống",
  activity: "Hoạt động xử lý",
  noActivity: "Chưa có hoạt động nào được ghi nhận.",
  model: "Mô hình",
  tokens: "Lượng ký tự xử lý",
  stop: "Hủy quy tắc này",
  sourceRead: "Đoạn nguồn đã ghim",
  showInstructions: "Nội dung hướng dẫn chính xác",
  failure: "Mã lỗi",
  close: "Đóng",
  backToRuleList: "Quay lại danh sách quy tắc",
  chooseRevision: "Chọn phiên bản kết quả",
  required: "Trường này là bắt buộc.",
  invalidCitation: "Nhập mã tài liệu và vị trí điều khoản (cách nhau bằng dấu |) trên mỗi dòng có nội dung.",
  invalidSource: "Nhập mã định danh phiên bản nguồn pháp lý hợp lệ.",
  // Dùng thuật ngữ tiếng Việt thống nhất cho Quy tắc đánh giá.
  preparedWithAssessmentRules: "Đủ điều kiện",
  assessmentRuleCount: "Số quy tắc đánh giá",
  selectForActivation: "Chọn để kích hoạt",
  activateSelectedAssessmentRules: "Kích hoạt quy tắc đánh giá đã chọn",
  // Matches the activation entry point in the default catalog view.
  activationSelectedCount: "Số kết quả đã chuẩn bị được chọn",
  activateConfirmTitle: "Kích hoạt quy tắc đánh giá đã chọn?",
  activateConfirmDescription:
    "Các kết quả đã lưu được chọn sẽ tạo thành Bộ quy tắc đang hoạt động tiếp theo và thay thế phiên bản hiện tại nếu có.",
  activateConfirmImpact:
    "Bộ quy tắc mới chỉ chứa quy tắc đánh giá từ các kết quả đã chọn. Đánh giá hiện có vẫn giữ phiên bản đã ghim; đánh giá mới sẽ dùng phiên bản thay thế.",
  currentActiveRuleCount: "Số quy tắc đánh giá trong Bộ quy tắc đang hoạt động hiện tại",
  noActiveRuleSet: "Hiện chưa có Bộ quy tắc đang hoạt động được phát hành",
  activating: "Đang kích hoạt",
  activationSuccess: "Các quy tắc đã chọn hiện thuộc Bộ quy tắc đang hoạt động",
  state_NOT_PREPARED: "Chưa chuẩn bị",
  state_PREPARED: "Đã chuẩn bị",
  // Dùng thuật ngữ tiếng Việt nhất quán cho trạng thái không có quy tắc đánh giá.
  state_NO_ASSESSMENT_RULE: "Không có quy tắc đánh giá",
  noAssessmentRuleGenerated:
    "Đã hoàn tất phân tích, không có quy tắc đánh giá được tạo.",
  state_FAILED: "Thất bại",
  state_RUNNING: "Đang xử lý",
  state_STALE: "Input đã cũ",
  state_INELIGIBLE: "Chưa đủ điều kiện",
  reason_SOURCE_UNAVAILABLE:
    "Phiên bản nguồn không có sẵn hoặc chưa được kích hoạt.",
  reason_INDEX_UNAVAILABLE: "Chưa hoàn tất chunking / xác thực chỉ mục nguồn.",
  reason_CITATION_INVALID:
    "Trích dẫn bắt buộc bị thiếu, không hợp lệ hoặc hiện chưa có hiệu lực.",
  reason_CATALOG_EMPTY: "Danh mục này chưa có quy tắc được nhập.",
  // Shortened menu action label per UI layout requirement so icon and label remain on one row.
  deleteCatalog: "Xóa",
  deleteCatalogTitle: "Xóa danh mục quy tắc pháp lý",
  deleteCatalogDescription:
    "Bạn có chắc chắn muốn xóa danh mục này? Tất cả các quy tắc đã soạn, phạm vi chọn và kết quả chuẩn bị thuộc danh mục sẽ bị xóa vĩnh viễn. Hành động này không thể hoàn tác.",
  deleteCatalogConfirm: "Xóa vĩnh viễn danh mục",
  deleteCatalogSuccess: "Đã xóa danh mục thành công.",
  deleteCatalogConflict:
    "Không thể xóa danh mục khi đang có tiến trình chuẩn bị quy tắc đang chạy hoặc trong hàng đợi.",
  eligibleLeafProvisions: "quy định đủ điều kiện",
  compositionPreview: "Ngữ cảnh pháp lý được ghép",
  // Reference previews distinguish confirmed excerpts from uncertain targets.
  referenceContext: "Điều khoản được dẫn chiếu",
  referenceAmbiguous: "Có nhiều quy định khớp với dẫn chiếu này.",
  referenceUnresolved: "Chưa xác định được quy định được dẫn chiếu.",
  referenceMissingInstrument: "Cần cung cấp thêm văn bản: {instrument}",
  // Identify the original source as the document containing the reference.
  referenceOrigin: "Văn bản gốc chứa dẫn chiếu",
  referenceOpenSource: "Mở văn bản nguồn",
  referenceTruncated: "Đoạn trích đã được rút gọn.",
  articleLevel: "Điều",
  clauseLevel: "Khoản",
  pointLevel: "Điểm",
  unresolvedContentNotice:
    "Một phần nội dung nguồn chưa được phân loại và vẫn được giữ để rà soát pháp lý.",
  selectedDocumentFiles: "tài liệu",
  guidance: "Hướng dẫn xử lý",
  providerLabel: "Nhà cung cấp",
  errorClassLabel: "Loại lỗi",
  failureDetailsTitle: "Chuẩn bị quy tắc thất bại",
  failureDetailsHelp: "Chi tiết nguyên nhân gián đoạn cho lần chạy này.",
  failureCredentialTitle: "Lỗi cấu hình hoặc xác thực API",
  failureCredentialDesc:
    "Không thể kết nối hoặc xác thực với mô hình AI do API Key hoặc thông tin xác thực bị thiếu, không hợp lệ hoặc đã hết hạn.",
  failureCredentialGuidance:
    "Kiểm tra lại cấu hình biến môi trường API Key trên máy chủ hoặc liên hệ quản trị viên.",
  failureConnectionTitle: "Lỗi kết nối tới máy chủ AI",
  failureConnectionDesc:
    "Hệ thống không thể kết nối tới API của nhà cung cấp AI trong thời gian cho phép.",
  failureConnectionGuidance:
    "Kiểm tra đường truyền mạng tới nhà cung cấp mô hình hoặc thử phân tích lại sau giây lát.",
  failureRateLimitTitle: "Vượt giới hạn gọi API (Rate Limit / Quota)",
  failureRateLimitDesc:
    "Tài khoản nhà cung cấp AI tạm thời bị giới hạn tần suất yêu cầu hoặc đã hết quota token.",
  failureRateLimitGuidance:
    "Vui lòng đợi vài phút trước khi thử lại hoặc kiểm tra số dư hạn mức tài khoản AI.",
  failureTimeoutTitle: "Quá thời gian chờ phản hồi từ AI",
  failureTimeoutDesc:
    "Mô hình AI không phản hồi kết quả trong thời gian chờ tối đa cho phép.",
  failureTimeoutGuidance:
    "Bấm 'Phân tích lại quy tắc này' để thử lại hoặc tăng thời gian chờ cấu hình của mô hình.",
  failureSchemaTitle: "Lỗi cấu trúc dữ liệu đầu ra",
  failureSchemaDesc:
    "Mô hình AI phản hồi dữ liệu không đúng định dạng quy chuẩn của bộ quy tắc tuân thủ.",
  failureSchemaGuidance:
    "Bấm 'Phân tích lại quy tắc này' để mô hình tạo lại cấu trúc hợp lệ.",
  failureBudgetTitle: "Vượt ngân sách thực thi mô hình",
  failureBudgetDesc:
    "Tiến trình đã sử dụng hết số lượt gọi mô hình hoặc lượng ký tự được cấp phép.",
  failureBudgetGuidance:
    "Kiểm tra cấu hình ngân sách thực thi hoặc thử lại với quy tắc ngắn gọn hơn.",
  failureSourceTitle: "Nguồn pháp lý chưa đủ điều kiện",
  failureSourceDesc:
    "Tài liệu nguồn chưa được lập chỉ mục đầy đủ, không có sẵn hoặc điều khoản trích dẫn không có hiệu lực.",
  failureSourceGuidance:
    "Kiểm tra lại trạng thái lập chỉ mục của nguồn pháp lý trong mục Nguồn pháp lý.",
  failureCitationTitle: "Dẫn chiếu điều khoản không hợp lệ",
  failureCitationDesc:
    "Trích dẫn quy tắc bị thiếu hoặc không khớp với văn bản nguồn đã lập chỉ mục.",
  failureCitationGuidance:
    "Kiểm tra lại danh sách trích dẫn của quy tắc để đảm bảo vị trí điều khoản khớp với văn bản nguồn.",
  failureRuleRejectedTitle: "Quy tắc đánh giá không được chấp nhận",
  failureRuleRejectedDesc:
    "Bản nháp không đáp ứng yêu cầu để tạo quy tắc đánh giá hợp lệ. Không có quy tắc đánh giá nào được chấp nhận từ lần phân tích này.",
  failureRuleRejectedGuidance:
    "Kiểm tra lại điều luật và ngữ cảnh văn bản nguồn trước khi phân tích lại.",
  failureRejectedSourceGuidance:
    "Bản nháp chưa liên kết đúng căn cứ pháp lý. Kiểm tra các điều khoản được trích dẫn.",
  failureRejectedBindingGuidance:
    "Bản nháp chưa liên kết đúng nghĩa vụ có thể đánh giá với tiêu chí. Kiểm tra liệu điều khoản có khía cạnh kiểm chứng được qua hệ thống hay không.",
  failureRejectedApplicabilityGuidance:
    "Bản nháp chưa xác định được điều kiện áp dụng có căn cứ từ nguồn luật.",
  failureRejectedStructureGuidance:
    "Bản nháp chưa đạt yêu cầu cấu trúc hoặc định danh. Điều này chưa chứng minh điều luật không thể đánh giá.",
  failureLegalReviewTitle: "Cần xem xét pháp lý",
  failureLegalReviewDesc:
    "Chưa đủ căn cứ xác định phạm vi pháp lý để tạo quy tắc đánh giá.",
  failureLegalReviewGuidance:
    "Kiểm tra điều luật và ngữ cảnh văn bản nguồn trước khi tiếp tục.",
  failureGenericTitle: "Quá trình phân tích quy tắc thất bại",
  failureGenericDesc:
    "Quá trình phân tích chưa hoàn tất thành công. Chưa xác định được nguyên nhân cụ thể.",
  failureGenericGuidance:
    "Bấm 'Phân tích lại quy tắc này' để thử lại hoặc kiểm tra nhật ký hoạt động bên dưới.",
  // Shortened catalog menu action labels so icon and text sit cleanly on a single row.
  importAssessmentRules: "Nhập",
  exportStructure: "Xuất",
  exportingStructure: "Đang xuất",
  importDialogTitle: "Nhập quy tắc đánh giá từ tệp dữ liệu",
  importDialogDescription:
    "Tải lên một hoặc nhiều tệp quy tắc đánh giá đã soạn cho danh mục này. Hãy kiểm tra trước; không có gì được ghi cho đến khi bạn xác nhận. Kết quả nhập mới chỉ ở trạng thái đã chuẩn bị — cần kích hoạt riêng.",
  importFiles: "Tệp dữ liệu nhập",
  importNoFiles: "Hãy chọn ít nhất một tệp dữ liệu.",
  importTooManyFiles: "Mỗi lần chỉ chọn tối đa 32 tệp.",
  importSelfAttest: "Xác nhận đã rà soát các quy tắc này",
  importSelfAttestHelp:
    "Dùng khi bạn là Quản trị viên đã rà soát nội dung các tệp này. Bước này thay cho người duyệt độc lập với các quy tắc chưa từng được ai khác duyệt phạm vi, và được ghi vào nhật ký kiểm toán dưới tên bạn.",
  importSelfAttestReason: "Lý do tự xác nhận",
  importSelfAttestReasonRequired: "Hãy nhập lý do tự xác nhận.",
  importSelfAttestReasonTooLong: "Lý do tối đa 2000 ký tự.",
  importFileInvalidJson: "Không phải định dạng dữ liệu hợp lệ.",
  importFileInvalidDocument: "Không đúng định dạng nhập quy tắc đánh giá.",
  importFileWrongCatalog: "Tệp nhắm tới danh mục khác với danh mục đang chọn.",
  importFileStaleRevision:
    "Phiên bản của danh mục đã đổi sau khi tệp được soạn. Hãy xuất lại dữ liệu đầu vào và soạn lại tệp.",
  importFileReady: "Sẵn sàng kiểm tra",
  importItems: "Mục nhập",
  importExcluded: "Loại trừ",
  importCheck: "Kiểm tra",
  importChecking: "Đang kiểm tra",
  importConfirm: "Nhập dữ liệu",
  importRunning: "Đang nhập",
  importClose: "Đóng",
  importCheckPassed: "Kiểm tra đạt. Xem tóm tắt rồi nhập dữ liệu.",
  importCheckFailed: "Kiểm tra phát hiện vấn đề. Hãy sửa tệp và kiểm tra lại.",
  importDone:
    "Nhập xong. Hãy chọn các quy tắc đã chuẩn bị và kích hoạt để áp dụng.",
  importWouldRecord: "Sẽ ghi mới",
  importRecorded: "Đã ghi mới",
  importUnmatched: "Không khớp điều khoản",
  importUnmatchedNotInCatalog: "Chưa có",
  importUnmatchedTextChanged: "Nội dung khác",
  importUnmatchedAmbiguous: "không phân biệt được quy tắc",
  importReplayed: "Không đổi",
  importErrorStale:
    "Danh mục hoặc nguồn đã thay đổi. Hãy xuất lại dữ liệu đầu vào và soạn lại tệp.",
  importErrorConflict:
    "Một quy tắc trong tệp đang được chuẩn bị. Hãy thử lại khi lượt chạy kết thúc.",
  importErrorInvalid: "Máy chủ từ chối nội dung tệp.",
  importIssueOutputInvalid: "Hãy kiểm tra cấu trúc tệp rồi thử lại.",
  importIssueSourceReferenceInvalid:
    "Một trích dẫn không khớp phiên bản nguồn pháp lý đã chọn.",
  importIssueRequirementLinkInvalid:
    "Một quy tắc đánh giá tham chiếu yêu cầu pháp lý không tồn tại hoặc không thể đánh giá.",
  importIssueIdentityInvalid:
    "Mã quy tắc bị trùng hoặc không thuộc quy tắc pháp lý đã chọn.",
  importIssueApplicabilityInvalid:
    "Hãy kiểm tra điều kiện áp dụng của yêu cầu pháp lý.",
  importErrorIneligible: "Một quy tắc trong tệp không đủ điều kiện chuẩn bị.",
  importErrorNotFound: "Một quy tắc trong tệp không thuộc danh mục này.",
  importErrorGeneric: "Yêu cầu nhập dữ liệu thất bại.",
  scopeAuthAction: "Duyệt phạm vi",
  scopeAuthTitle: "Phê duyệt ngữ nghĩa phạm vi",
  scopeAuthDescription:
    "Kiểm tra, phê duyệt hoặc thu hồi quyết định ngữ nghĩa gắn nguồn pháp lý cho quy tắc pháp lý này.",
  scopeAuthKeyLabel: "Mã phạm vi (64 ký tự)",
  scopeAuthLoad: "Tải bản nháp",
  scopeAuthStateLabel: "Trạng thái",
  scopeAuthRevisionLabel: "Phiên bản",
  scopeAuthAuthorLabel: "Người gửi",
  scopeAuthReviewerLabel: "Người phê duyệt",
  scopeAuthApproveConfirm:
    "Tôi đã kiểm tra độc lập diễn giải pháp lý này với trích dẫn nguồn đã ghim.",
  scopeAuthApproveAction: "Phê duyệt",
  scopeAuthRevokeReasonLabel: "Lý do thu hồi",
  scopeAuthRevokeConfirm:
    "Xác nhận thu hồi phê duyệt này khỏi các lần xuất bản mới.",
  scopeAuthRevokeAction: "Thu hồi phê duyệt",
  scopeAuthError: "Thao tác phê duyệt phạm vi thất bại.",
  scopeAuthSuccess: "Đã cập nhật trạng thái phê duyệt phạm vi.",
  scopeAuthCitationsTitle: "Trích dẫn nguồn pháp lý đã ghim",
  scopeAuthRequirementsTitle: "Yêu cầu pháp lý & Mệnh đề quy phạm",
  scopeAuthDecisionsTitle: "Phân loại pháp lý",
  scopeAuthRulesTitle: "Quy tắc đánh giá & Tiêu chí đánh giá",
  scopeAuthDigestLabel: "Mã băm quyết định",
  scopeAuthStageLabel: "Phân loại",
  scopeAuthDeliverableLabel: "Sản phẩm kỹ thuật",
  scopeAuthRationaleLabel: "Lý do",
  scopeAuthActorLabel: "Chủ thể",
  scopeAuthModalityLabel: "Tính chất",
  scopeAuthActionLabel: "Nghĩa vụ",
  scopeAuthSubmitCandidateAction: "Gửi bản nháp để duyệt pháp lý",
  scopeAuthRegenerateAction: "Tạo lại quy tắc",
  importPipelineTitle: "Nhập dữ liệu và kích hoạt",
  importStep1: "1 · Kiểm tra dữ liệu, nguồn và rà soát pháp lý",
  importStep2: "2 · Nhập kết quả đã chuẩn bị",
  importStep3: "3 · Xác nhận kích hoạt Bộ quy tắc",
  importStepNotChecked: "Chưa kiểm tra",
  importStepPassed: "Đạt",
  importStepFailed: "Thất bại",
  importStepReady: "Sẵn sàng",
  importStepBlocked: "Bị chặn",
  importStepNotImported: "Chưa nhập",
  importStepPrepared: "Đã chuẩn bị",
  importStepNotActive: "Chưa kích hoạt",
  importStepActive: "Đang hoạt động",
  importHeroSelectedCatalog: "Danh mục đang chọn",
  importHeroJsonReady: "Tệp dữ liệu đã sẵn sàng",
  importHeroReadyToImport: "Sẵn sàng nhập",
  importHeroCheckFailed: "Kiểm tra thất bại",
  importHeroImportedSummary: "Kết quả đã sẵn sàng",
  importHeroConfirmActivation: "Xác nhận kích hoạt Bộ quy tắc",
  importHeroActivated: "Đã kích hoạt Bộ quy tắc",
  importChangeFiles: "Chọn lại tệp",
  importReviewActivation: "Xem lại kích hoạt",
  importBackToCatalog: "Quay lại danh mục",
  importConfirmActivation: "Xác nhận kích hoạt",
  importCancelActivation: "Hủy",
  importActivationNotice:
    "Phiên bản mới chỉ chuyển sang ĐANG HOẠT ĐỘNG sau khi máy chủ xác nhận. Phiên bản cũ và các đánh giá đang chạy giữ nguyên.",
  importActivatedSummary:
    "Bộ quy tắc mới đã ở trạng thái ĐANG HOẠT ĐỘNG cho các đánh giá mới. Các đánh giá hiện có giữ nguyên phiên bản đã ghim.",
  importNoActivatableRules:
    "Chưa có quy tắc nào sau khi nhập chứa quy tắc đánh giá hợp lệ để kích hoạt Bộ quy tắc.",
  batchCancelRun: "Hủy lượt chạy",
  batchCancellingRun: "Đang hủy",
  batchCancelError:
    "Không thể hủy lượt chạy quy tắc này. Hãy làm mới để kiểm tra trạng thái thực tế.",
  attemptHistoryTitle: "Lịch sử các lần thử",
  attemptLabel: "Lần thử",
  currentPreparedRuleLabel: "Quy tắc đã chuẩn bị hiện tại",
  existingResultPreserved:
    "Kết quả đã chuẩn bị hiện tại vẫn được giữ nguyên cho đến khi bản mới được rà soát và chấp nhận.",
  regenerationRequestedTitle: "Đã gửi yêu cầu tạo lại",
  regenerationRequestedDescription:
    "Một lần thử chuẩn bị mới đã được đưa vào hàng đợi cho quy tắc này mà không ghi đè kết quả đang có.",
  openBatchRun: "Xem lượt chuẩn bị",
  inspectAttempt: "Xem chi tiết",
  activateCurrentActiveLabel: "Bộ quy tắc đang hoạt động",
  importFileDuplicate:
    "Phát hiện tệp dữ liệu trùng lặp; hãy bỏ tệp trùng trước khi tiếp tục.",
  importSelectAllEligible: "Chọn tất cả mục đủ điều kiện",
  importClearSelection: "Bỏ chọn",
  importSelectedForActivation:
    "Kết quả đã chọn để kích hoạt: {selected} / {eligible} mục đủ điều kiện",
  importExcludedFromActivation: "Các mục không đủ điều kiện kích hoạt",
  importNoSelectionError:
    "Hãy chọn ít nhất một kết quả hợp lệ đã nhập trước khi xem lại kích hoạt.",
  importPartialTitle: "Đã hoàn tất một phần khi nhập nhiều tệp",
  importPartialNotice:
    "Từng tài liệu được ghi tuần tự lên máy chủ. Đã lưu {committed} tài liệu trước khi xảy ra lỗi; các tệp còn lại đã dừng và các tệp trước đó không tự hoàn tác.",
  importStaleCheckTitle: "Kết quả kiểm tra thử đã cũ",
  importStaleCheckDescription:
    "Phiên bản danh mục, tệp đầu vào hoặc tự xác thực đã thay đổi sau lần kiểm tra thử. Hãy chạy lại Kiểm tra dữ liệu trước khi nhập.",
  importStaleActivationTitle:
    "Trạng thái danh mục đã thay đổi trước khi xác nhận",
  importStaleActivationDescription:
    "Phiên bản danh mục hoặc Bộ quy tắc đang hoạt động đã thay đổi sau khi mở màn hình xác nhận. Hãy kiểm tra lại trước khi kích hoạt.",
  importPinnedCatalogLabel: "Phiên bản đã ghim",
  importProvenanceBadgeOfficial: "Nguồn Công báo Việt Nam chính thức",
  importProvenanceBadgeWarning: "Nguồn chưa xác minh thuộc Công báo chính thức",
  importNoAgentExecutionNote:
    "Nhập dữ liệu chỉ lưu kết quả quy tắc hợp lệ để rà soát; không chạy tác tử AI và không tự kích hoạt Bộ quy tắc.",
  workflowStaleActivationNotice:
    "Phiên bản danh mục, Bộ quy tắc đang hoạt động hoặc kết quả quy tắc đã chọn vừa thay đổi. Hãy quay lại danh mục và chọn lại.",
  batchCancelConfirmTitle: "Hủy lượt chạy chuẩn bị quy tắc này?",
  batchCancelConfirmDescription:
    "Thao tác hủy sẽ dừng lượt chạy hiện tại một cách an toàn và giữ nguyên các kết quả đã hoàn tất trước đó.",
  batchCancelConfirmAction: "Xác nhận hủy lượt chạy",
  batchCancelDismissAction: "Tiếp tục giữ",
  resultOverviewTab: "Tổng quan & tiêu chí",
  resultLegalReviewTab: "Đối chiếu pháp lý",
  resultHistoricalScopeTab: "Lịch sử phạm vi",
  resultLegalComparisonTitle: "Rà soát quy tắc pháp lý đã chuẩn bị",
  resultLegalComparisonDescription:
    "Đối chiếu trích dẫn nguồn pháp luật Việt Nam đã ghim với các yêu cầu và tiêu chí kỹ thuật được chuẩn bị.",
  resultHistoricalScopeReadonlyNote:
    "Phạm vi nghiệp vụ cố định của LCSP là Chỉ dành cho phát triển (LCSP-424). Luồng gửi, phê duyệt và thu hồi Phạm vi độc lập đã được gỡ bỏ; mục chỉ đọc này hiển thị hồ sơ lịch sử nếu còn lưu trên quy tắc.",
  resultNoHistoricalScopeRecord:
    "Không có hồ sơ ủy quyền phạm vi lịch sử nào được lưu trên quy tắc pháp lý này.",
  resultRegenerationQueuedBadge: "Lần thử {attempt} · Đang xếp hàng",
  resultAcceptedResultSubtitle:
    "Kết quả đã chấp nhận hiện tại vẫn được giữ nguyên và bất biến trong khi lần tạo lại mới đang xếp hàng.",
  resultUnsupportedDecisionNotice:
    "M19 chưa kích hoạt API Từ chối hoặc Yêu cầu sửa cho từng quy tắc riêng lẻ. Hãy tạo lại quy tắc này hoặc xử lý ở mục duyệt phân nhóm độc lập.",
  importCandidateEligible: "Đủ điều kiện",
  importCandidateIneligible: "Không đủ điều kiện",
  importCandidateZeroRules: "0 quy tắc đánh giá",
  provisionsCount: "{count} điều khoản",
  scopeAuthStates: {
    DRAFT: "Bản nháp",
    APPROVED: "Đã phê duyệt",
    REJECTED: "Đã từ chối",
  },
  scopeAuthStages: {
    DEVELOPMENT: "Phát triển",
    NON_DEVELOPMENT: "Ngoài phát triển",
    LEGAL_REVIEW_REQUIRED: "Cần rà soát pháp lý",
  },
  scopeAuthModalities: {
    OBLIGATION: "Nghĩa vụ bắt buộc",
    PROHIBITION: "Hành vi bị cấm",
    PERMISSION: "Được phép",
    MUST: "Bắt buộc",
    MUST_NOT: "Không được phép",
    MAY: "Có thể",
  },
  carryForward: {
    action: "Mang quy tắc sang",
    title: "Mang các quy tắc đã chuẩn bị sang",
    description:
      "Mang các quy tắc đã được chuẩn bị cho một phiên bản nguồn pháp lý trước đó sang danh mục này. Chỉ những quy tắc có các điều khoản được trích dẫn không thay đổi mới được mang sang; các quy tắc còn lại được liệt kê để bạn chuẩn bị lại.",
    baseLabel: "Danh mục trước đó",
    basePlaceholder: "Chọn danh mục để mang quy tắc sang",
    baseRequired: "Hãy chọn danh mục trước đó.",
    noBase: "Không có danh mục nào khác để mang quy tắc sang.",
    confirmLabel:
      "Tôi xác nhận các quy tắc không thay đổi này vẫn áp dụng cho nguồn này",
    confirmHelp:
      "Các quy tắc được mang sang cần được phê duyệt lại cho nguồn này. Xác nhận và lý do của bạn được lưu trong nhật ký kiểm toán.",
    reasonLabel: "Lý do xác nhận của bạn",
    reasonRequired: "Hãy nêu lý do xác nhận của bạn.",
    check: "Kiểm tra",
    checking: "Đang kiểm tra",
    run: "Mang sang",
    running: "Đang mang sang",
    close: "Đóng",
    previewNotice: "Chỉ xem trước. Chưa có gì được ghi lại.",
    doneNotice:
      "Đã ghi nhận việc mang quy tắc sang. Hãy rà soát và phát hành các quy tắc từ danh mục này như bình thường.",
    failure:
      "Không thể hoàn tất việc mang quy tắc sang. Hãy kiểm tra danh mục này thuộc một nguồn nháp và bạn đã xác nhận các quy tắc, rồi thử lại.",
    resultsHeading: "Kết quả theo từng quy tắc",
    noRules: "Danh mục trước đó không có quy tắc đã chuẩn bị để mang sang.",
    newProvisions: "Điều khoản mới trong nguồn này",
    outcome: {
      CARRIED: "Đã mang sang",
      ALREADY_CURRENT: "Đã cập nhật",
      NEEDS_PREPARATION: "Cần chuẩn bị lại",
      NOT_PORTABLE: "Không thể mang sang",
      UNMATCHED: "Không khớp",
    },
    change: {
      AMENDED: "Bị thay đổi bởi một văn bản sửa đổi đã xác nhận",
      // Giải thích vì sao điều khoản cần chuẩn bị lại dù nội dung gốc trùng khớp.
      EFFECT_UNRESOLVED: "Cần rà soát sửa đổi",
      CONTENT_CHANGED: "Nội dung đã thay đổi",
      REMOVED: "Điều khoản đã bị bỏ",
    },
    unmatched: {
      NOT_IN_CATALOG:
        "Không có quy tắc nào trong danh mục này bao phủ điều khoản",
      SOURCE_TEXT_CHANGED: "Nội dung của điều khoản đã thay đổi",
      AMBIGUOUS: "Nhiều quy tắc cùng trích dẫn một điều khoản",
      DEFAULT: "Không tìm được quy tắc khớp duy nhất",
    },
  },
};
