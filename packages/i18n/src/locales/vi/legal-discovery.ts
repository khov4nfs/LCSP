import type { LegalDiscoveryMessages } from "../en/legal-discovery.ts";

export const viLegalDiscovery: LegalDiscoveryMessages = {
  metadataTitle: "Phát hiện văn bản pháp luật",
  metadataDescription:
    "Xem xét các văn bản mới từ nguồn chính thức và các văn bản trong thư viện có thay đổi hiệu lực.",
  title: "Phát hiện văn bản pháp luật",
  description:
    "Các văn bản mới trên Công báo đang chờ bạn quyết định. Không có gì được thêm vào thư viện cho đến khi bạn duyệt, và việc duyệt không bao giờ kích hoạt một phiên bản.",
  tabs: { candidates: "Văn bản mới", alerts: "Cần cập nhật" },
  filters: { statusLabel: "Hiển thị" },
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
  },
  matchedReasons: {
    technology: "Công nghệ",
    artificial_intelligence: "Trí tuệ nhân tạo",
    data_protection: "Bảo vệ dữ liệu",
    cybersecurity: "An ninh mạng",
    electronic_transactions: "Giao dịch điện tử",
    "issuing-body": "Do cơ quan được quan tâm ban hành",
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
