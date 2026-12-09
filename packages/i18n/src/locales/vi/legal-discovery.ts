import type { LegalDiscoveryMessages } from "../en/legal-discovery.ts";

export const viLegalDiscovery: LegalDiscoveryMessages = {
  metadataTitle: "Phát hiện văn bản pháp luật",
  metadataDescription:
    "Xem xét các văn bản mới từ nguồn chính thức và các văn bản trong thư viện có thay đổi hiệu lực.",
  title: "Phát hiện văn bản pháp luật",
  description:
    "Các văn bản mới trên Công báo đang chờ bạn quyết định. Không có gì được thêm vào thư viện cho đến khi bạn duyệt, và việc duyệt không bao giờ kích hoạt một phiên bản.",
  tabs: { candidates: "Văn bản mới", alerts: "Cần cập nhật" },
  filters: {
    // Visible labels distinguish the two selectors and name the reset action.
    statusLabel: "Trạng thái",
    sourceLabel: "Nguồn",
    allSources: "Tất cả nguồn",
    reset: "Đặt lại bộ lọc",
  },
  backfill: {
    title: "Nạp các luật hiện có từ cơ sở dữ liệu quốc gia",
    description:
      "Quét cơ sở dữ liệu quốc gia một lần và đề xuất các luật còn hiệu lực thuộc những chủ đề đang theo dõi để bạn xem xét trong mục Văn bản mới. Việc này mất vài giờ; bạn có thể dừng và tiếp tục sau.",
    actions: {
      start: "Bắt đầu nạp",
      resume: "Tiếp tục",
      startAgain: "Bắt đầu lại",
      stop: "Dừng",
    },
    states: {
      notStarted: "Chưa bắt đầu",
      running: "Đang chạy",
      stopped: "Đã dừng",
      finished: "Đã xong",
      stalled: "Đã lâu không có tiến triển. Hãy tiếp tục để chạy lại.",
    },
    progress:
      "Phần {file}/{total}: đã kiểm tra {scanned} văn bản, đã đọc {read}, đã đề xuất {found} để xem xét.",
    problemLabel: "Lý do dừng",
  },
  statuses: {
    PENDING_REVIEW: "Chờ xem xét",
    FILTERED_OUT: "Đã lọc bỏ",
    APPROVED: "Đang nhập",
    IMPORTED: "Đã thêm vào bản nháp",
    IMPORT_FAILED: "Nhập thất bại",
    DISMISSED: "Đã bỏ qua",
  },
  alertReasons: {
    EFFECT_STATUS_CHANGED: "Hiệu lực pháp lý đã thay đổi",
    CONTENT_CHANGED: "Nội dung đã thay đổi",
  },
  sources: {
    CONG_BAO: "Công báo",
    VBPL: "Cơ sở dữ liệu quốc gia về pháp luật",
  },
  jobKinds: {
    DISCOVER: "Tìm văn bản mới",
    CHECK_LIBRARY: "Kiểm tra văn bản trong thư viện",
    BACKFILL: "Nạp các luật hiện có từ cơ sở dữ liệu quốc gia",
  },
  matchedReasons: {
    technology: "Công nghệ",
    artificial_intelligence: "Trí tuệ nhân tạo",
    data_protection: "Bảo vệ dữ liệu",
    cybersecurity: "An ninh mạng",
    electronic_transactions: "Giao dịch điện tử",
    "issuing-body": "Do cơ quan được quan tâm ban hành",
    "referenced-by-library": "Được một văn bản trong thư viện dẫn chiếu",
    other: "Chủ đề khác",
  },
  failureCodes: {
    HOST_IS_ADDRESS: "Địa chỉ nguồn phải là tên một trang web công khai.",
    INVALID_URL: "Địa chỉ nguồn không hợp lệ.",
    SCHEME_NOT_HTTPS: "Địa chỉ nguồn phải dùng HTTPS.",
    CREDENTIALS_IN_URL: "Địa chỉ nguồn không được chứa thông tin đăng nhập.",
    PORT_NOT_ALLOWED: "Địa chỉ nguồn dùng cổng không được phép.",
    HOST_NOT_RESOLVABLE: "Không tìm thấy trang web nguồn.",
    ADDRESS_NOT_PUBLIC: "Trang web nguồn không truy cập được công khai.",
    TOO_MANY_REDIRECTS: "Địa chỉ nguồn chuyển hướng quá nhiều lần.",
    REDIRECT_REJECTED: "Địa chỉ nguồn chuyển hướng đến nơi không được phép.",
    RESPONSE_NOT_OK: "Trang web nguồn không cung cấp được văn bản.",
    CONTENT_TYPE_NOT_ALLOWED: "Nguồn trả về loại tệp không được hỗ trợ.",
    RESPONSE_TOO_LARGE: "Văn bản nguồn quá lớn.",
    RESPONSE_EMPTY: "Nguồn trả về văn bản rỗng.",
    TIMED_OUT: "Trang web nguồn phản hồi quá lâu.",
    CONNECTION_FAILED: "Không kết nối được tới trang web nguồn.",
    SOURCE_UNAVAILABLE: "Trang web nguồn hiện không khả dụng.",
    RSS_PARSE_FAILED: "Không đọc được nguồn cấp dữ liệu.",
    HOST_NOT_ALLOWED: "Địa chỉ nguồn không nằm trong danh sách được duyệt.",
    SCHEME_NOT_ALLOWED: "Địa chỉ nguồn phải dùng HTTPS.",
    REDIRECT_NOT_ALLOWED: "Nguồn đã chuyển hướng yêu cầu.",
    VBPL_RESPONSE_INVALID: "Cơ sở dữ liệu quốc gia trả lời theo cách không mong đợi.",
    VBPL_EFFECT_STATUS_MISSING: "Cơ sở dữ liệu quốc gia không nêu hiệu lực pháp lý.",
    IMPORT_FAILED: "Không thể thêm văn bản vào bản nháp.",
    LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED:
      "Bản nháp đã đạt số tài liệu tối đa của một phiên bản thư viện. Hãy kích hoạt phiên bản này rồi thêm phần còn lại vào bản nháp tiếp theo.",
    SOURCE_RESPONSE_INVALID:
      "Cơ sở dữ liệu quốc gia trả lời theo cách không mong đợi.",
    BACKFILL_TOO_MANY_FAILURES:
      "Cơ sở dữ liệu quốc gia liên tục lỗi nên việc nạp đã dừng.",
    BACKFILL_CURSOR_INVALID: "Không đọc được vị trí đã lưu của việc nạp.",
    SITEMAP_SHAPE_CHANGED:
      "Cơ sở dữ liệu quốc gia đã đổi cách liệt kê văn bản.",
    API_REJECTED: "Hệ thống từ chối dữ liệu mà lần tìm kiếm gửi lên nên lần chạy đã dừng.",
    API_UNAVAILABLE: "Không kết nối được hệ thống để lưu kết quả; lần chạy tiếp theo sẽ thử lại.",
    RSS_SHAPE_CHANGED: "Nguồn tin đã đổi bố cục nên không thể đọc được.",
    other: "Lần chạy gần nhất chưa hoàn tất.",
  },
  candidates: {
    emptyTitle: "Không có văn bản mới cần xem xét",
    emptyDescription:
      "Khi một văn bản liên quan được ban hành, nó sẽ xuất hiện ở đây để bạn quyết định.",
    loadFailed: "Không tải được danh sách văn bản mới.",
    numberLabel: "Số hiệu",
    typeLabel: "Loại",
    foundLabel: "Phát hiện",
    relevanceLabel: "Mức liên quan",
    matchedLabel: "Chủ đề khớp",
    sourcesLabel: "Tìm thấy tại",
    openSource: "Mở nguồn",
    addedToDraft: "Đã thêm vào bản nháp của thư viện.",
    failureLabel: "Lý do thất bại",
    showMore: "Hiển thị thêm",
    importInProgress: "Việc nhập đang chạy. Bạn có thể quyết định lại nếu nó không hoàn tất.",
    importStalled: "Việc nhập chưa hoàn tất. Bạn có thể thử lại hoặc bỏ qua.",
  },
  effectStates: {
    IN_FORCE: "Còn hiệu lực",
    PARTLY_EXPIRED: "Hết hiệu lực một phần",
    NOT_YET_IN_FORCE: "Chưa có hiệu lực",
    SUSPENDED: "Ngưng hiệu lực",
    EXPIRED: "Hết hiệu lực",
    NO_LONGER_APPLICABLE: "Không còn phù hợp",
  },
  outcomes: {
    imported: "Văn bản đã được thêm vào bản nháp của thư viện.",
    importFailed: "Không thể thêm văn bản vào bản nháp. Lý do hiển thị bên dưới; bạn có thể thử lại.",
  },
  alerts: {
    emptyTitle: "Không có văn bản nào trong thư viện cần cập nhật",
    emptyDescription:
      "Bạn sẽ được báo tại đây khi một văn bản trong thư viện thay đổi hiệu lực hoặc nội dung tại nguồn.",
    loadFailed: "Không tải được các cảnh báo.",
    libraryDocumentFallback: "Một văn bản trong thư viện",
    effectFrom: "Trong thư viện",
    effectTo: "Tại nguồn hiện nay",
    contentChangedDetail:
      "Nội dung tại nguồn khác với lần kiểm tra trước.",
    foundLabel: "Ghi nhận",
    nothingChangesNote: "Chưa có gì trong thư viện bị thay đổi.",
  },
  actions: {
    approve: "Thêm vào bản nháp thư viện",
    retry: "Thử nhập lại",
    dismiss: "Bỏ qua",
    promote: "Chuyển sang xem xét",
    acknowledge: "Đã xem",
    tryAgain: "Thử lại",
    cancel: "Hủy",
    confirmApprove: "Thêm vào bản nháp",
  },
  approveDialog: {
    title: "Thêm văn bản này vào bản nháp thư viện?",
    description:
      "Văn bản được tải từ nguồn chính thức và thêm vào bản nháp. Bạn quyết định riêng khi nào kích hoạt thư viện.",
    targetLabel: "Nơi văn bản được thêm vào",
    targetOpenDraft: "Bản nháp đang mở",
    targetNewDraft:
      "Hiện không có bản nháp nào đang mở, nên một bản nháp mới sẽ được tạo từ thư viện đang hoạt động.",
    targetUnknown:
      "Bản nháp được chọn khi bạn xác nhận: bản nháp đang mở, hoặc một bản mới nếu chưa có.",
  },
  sourceStatus: {
    title: "Tình trạng nguồn",
    lastSuccess: "Lần chạy thành công gần nhất",
    lastFailure: "Sự cố gần nhất",
    neverRun: "Chưa chạy",
    noFailure: "Không có sự cố",
  },
  errors: {
    actionFailed:
      "Không thể hoàn tất thao tác. Hãy tải lại danh sách và thử lại.",
  },
};
