import type { AssessmentMessages } from "../../types.ts";

export const viAssessment: AssessmentMessages = {
  activity: {
    factAccepted: "Thông tin đã được chấp nhận",
    ruleInvestigationStarted: "Đã bắt đầu điều tra quy tắc",
    rootStarted: "Đã bắt đầu đánh giá",
    taskStarted: "Đã bắt đầu nghiên cứu kho mã",
    taskFinished: "Đã hoàn tất nghiên cứu kho mã",
    modelStepCompleted: "Đã hoàn tất bước suy luận đánh giá",
    repositoryInspected: "Đã kiểm tra bằng chứng trong kho mã",
  },
  tracking: {
    reportReadyTitle: "Báo cáo cuối cùng đã sẵn sàng cho {name}",
    reportReadyDescription: "Báo cáo tuân thủ chuẩn hoá đã sẵn sàng để tải về.",
    reassessmentRequiredTitle: "Phát hiện commit mới cho {name}",
    reassessmentRequiredDescription: "Mã nguồn có commit mới hơn ({commit}) so với bản chụp đã đánh giá. Cần thực hiện đánh giá lại.",
    outcomeCompletedTitle: "Đã hoàn thành đánh giá cho {name}",
    outcomeCompletedDescription: "Đánh giá đã hoàn tất trên toàn bộ các quy tắc chuẩn.",
  },
  reassessment: {
    action: { open: "Đánh giá lại" },
    page: {
      title: "Đánh giá lại",
      subtitle:
        "Tạo một đánh giá mới từ “{name}”. Đánh giá gốc và báo cáo của nó không bị thay đổi.",
      back: "Quay lại báo cáo",
      loading: "Đang tải các lựa chọn đánh giá lại",
      loadFailed: "Không thể tải các lựa chọn đánh giá lại.",
      retry: "Thử lại",
      notEligibleTitle: "Chưa thể đánh giá lại đánh giá này",
      notEligibleBody:
        "Bạn chỉ có thể đánh giá lại khi đánh giá đã kết thúc. Hãy quay lại khi báo cáo đã sẵn sàng.",
    },
    base: {
      heading: "Đánh giá gốc",
      ruleSet: "Căn cứ pháp lý: phiên bản {version}",
      repository: "{repository}",
      commit: "Commit {commit}",
    },
    repositories: {
      heading: "Mã nguồn",
      description:
        "Chọn phiên bản của từng kho mã để đánh giá. Commit được chốt khi bạn xem trước, nên sẽ không thay đổi trong lúc bạn xem xét.",
      sourceFolder: "Thư mục mã nguồn: {path}",
      keep: "Giữ nguyên commit trước",
      keepHint: "Đánh giá đúng phần mã đã được đánh giá trước đó.",
      branch: "Commit mới nhất của một nhánh",
      branchHint: "Dùng commit mới nhất của nhánh tại thời điểm xem trước.",
      commit: "Một commit cụ thể",
      commitHint: "Nhập mã commit đầy đủ.",
      ref: "Một thẻ hoặc tham chiếu",
      refHint: "Dùng commit mà thẻ hoặc tham chiếu đang trỏ tới.",
      branchLabel: "Tên nhánh",
      commitLabel: "Mã commit",
      refLabel: "Thẻ hoặc tham chiếu",
      branchPlaceholder: "develop",
      commitPlaceholder: "Mã commit gồm 40 ký tự",
      refPlaceholder: "v2.1.0",
    },
    legal: {
      heading: "Căn cứ pháp lý",
      description:
        "Chọn phiên bản các quy định pháp lý dùng để đánh giá. Kết quả luôn ghi rõ phiên bản đã dùng.",
      same: "Giữ phiên bản pháp lý trước",
      sameHint: "Đánh giá theo phiên bản {version}, như lần trước.",
      latest: "Phiên bản mới nhất đã được duyệt",
      latestHint: "Đánh giá theo phiên bản {version}, là phiên bản hiện hành hôm nay.",
      latestNone: "Hiện chưa có phiên bản pháp lý hiện hành.",
      specific: "Một phiên bản pháp lý trước đây",
      specificHint:
        "Đánh giá theo một phiên bản không còn hiện hành. Báo cáo sẽ nêu rõ đây không phải tình trạng pháp lý hôm nay.",
      specificLabel: "Phiên bản pháp lý",
      specificPlaceholder: "Chọn một phiên bản",
      specificNone: "Chưa có phiên bản pháp lý trước đây nào để chọn.",
      supersededOn: "Phiên bản {version}, được thay thế ngày {date}",
    },
    scope: {
      heading: "Phạm vi đánh giá",
      description:
        "Chọn các quy tắc cần đánh giá. Quy tắc không có trong phiên bản pháp lý đã chọn sẽ được liệt kê trước khi bạn xác nhận.",
      previous: "Các quy tắc đã đánh giá trước đó",
      previousHint: "{count} quy tắc từ đánh giá trước.",
      full: "Tất cả quy tắc",
      fullHint: "Mọi quy tắc của phiên bản pháp lý đã chọn.",
      custom: "Chọn lại quy tắc",
      customHint: "Chọn các quy tắc cần đánh giá từ danh mục trước đó.",
      searchLabel: "Tìm quy tắc",
      searchPlaceholder: "Tìm theo tên quy tắc",
      selectedCount: "Đã chọn {selected} trên {total} quy tắc",
      selectVisible: "Chọn các quy tắc đang hiển thị",
      clearAll: "Bỏ chọn tất cả",
      noMatch: "Không có quy tắc nào khớp với tìm kiếm.",
      listLabel: "Các quy tắc cần đánh giá",
    },
    context: {
      heading: "Bối cảnh kinh doanh",
      description:
        "Câu trả lời về hoạt động kinh doanh quyết định quy tắc nào áp dụng cho bạn. Câu trả lời luôn được xác nhận trong đánh giá mới.",
      collect: "Thu thập lại",
      collectHint: "Trả lời lại các câu hỏi về hoạt động kinh doanh từ đầu.",
      confirm: "Xem lại các câu trả lời trước",
      confirmHint:
        "Các câu trả lời trước được gợi ý lại. Không có gì được chấp nhận cho đến khi bạn xác nhận trong đánh giá mới.",
    },
    execution: {
      heading: "Loại lượt chạy",
      full: "Đánh giá đầy đủ",
      fullHint:
        "Mọi quy tắc đã chọn đều được đánh giá lại. Các quyết định trước đó không được tái sử dụng giữa các phiên bản.",
    },
    actions: {
      preview: "Xem trước đánh giá lại",
      previewing: "Đang chuẩn bị bản xem trước",
      edit: "Thay đổi lựa chọn",
      confirm: "Bắt đầu đánh giá lại",
      confirming: "Đang bắt đầu đánh giá lại",
      openAssessment: "Mở đánh giá mới",
    },
    review: {
      heading: "Xem lại trước khi bắt đầu",
      description:
        "Đây chính xác là những gì sẽ được đánh giá. Khi bắt đầu, hệ thống tạo một đánh giá mới và trừ vào số dư của bạn.",
      repositoriesHeading: "Mã nguồn",
      changed: "Có thay đổi",
      unchanged: "Không đổi",
      previousCommit: "Trước",
      newCommit: "Sau",
      legalHeading: "Căn cứ pháp lý",
      ruleSet: "Phiên bản pháp lý {version}",
      evaluationDate: "Đánh giá tại ngày {date}",
      historicalTitle: "Phiên bản pháp lý trước đây",
      historicalBody:
        "Đánh giá lại này dùng một phiên bản pháp lý không còn hiện hành. Báo cáo mô tả mức tuân thủ theo phiên bản đó và không đại diện cho tình trạng pháp lý hôm nay.",
      scopeHeading: "Quy tắc",
      ruleCount: "Sẽ đánh giá {count} quy tắc",
      versionChanged: "{count} quy tắc trong số đó đã đổi cách diễn đạt ở phiên bản pháp lý này.",
      fullRun: "Mọi quy tắc đều được đánh giá lại; các quyết định trước đó không được tái sử dụng.",
      unmappedHeading: "Quy tắc cần bạn lưu ý",
      unmappedBody:
        "Các quy tắc này không có trong phiên bản pháp lý đã chọn nên sẽ không được đánh giá. Hãy xác nhận bạn đã hiểu trước khi bắt đầu.",
      unmappedItem: "{rule} (phiên bản trước: {version})",
      acknowledgeAll: "Tôi hiểu các quy tắc này sẽ không được đánh giá",
      contextHeading: "Các câu trả lời kinh doanh trước đây",
      contextBody:
        "{count} câu trả lời trước sẽ được gợi ý lại trong đánh giá mới. Bạn vẫn xác nhận từng câu ở đó.",
      expires: "Bản xem trước này có hiệu lực đến {time}.",
    },
    origin: {
      heading: "Được tạo từ một đánh giá trước đó",
      description: "{trigger}. Đánh giá tại ngày {date}.",
      commitChange: "{repository}: {previous} sang {target}",
      openOriginal: "Mở báo cáo gốc",
      historyHeading: "Các lần đánh giá lại từ đánh giá này",
      historyItem: "{trigger}, {date}",
      historyOpen: "Mở",
      triggers: {
        MANUAL_RERUN: "Chạy lại với cùng mã nguồn và phiên bản pháp lý",
        MANUAL_CODE_REASSESSMENT: "Mã nguồn mới, cùng phiên bản pháp lý",
        MANUAL_LEGAL_REASSESSMENT: "Cùng mã nguồn, phiên bản pháp lý mới",
        MANUAL_CODE_AND_LEGAL_REASSESSMENT: "Mã nguồn mới và phiên bản pháp lý mới",
      },
    },
    result: {
      failedTitle: "Đã tạo đánh giá mới nhưng chưa thể bắt đầu",
      failedBody:
        "Hãy mở đánh giá mới để xem trạng thái. Nếu cần thử lại, hãy tạo một lượt đánh giá lại mới.",
    },
    errors: {
      revisionRequired: "Nhập tên nhánh, commit hoặc thẻ.",
      commitInvalid: "Nhập mã commit đầy đủ (từ 40 ký tự).",
      ruleSetRequired: "Hãy chọn một phiên bản pháp lý.",
      rulesRequired: "Hãy chọn ít nhất một quy tắc.",
      baseNotEligible:
        "Chưa thể đánh giá lại cho đến khi đánh giá này kết thúc.",
      accessLost:
        "Không còn truy cập được kho mã. Hãy kết nối lại rồi thử lại.",
      revisionNotResolvable:
        "Không tìm thấy phiên bản mã nguồn đó. Hãy kiểm tra tên rồi thử lại.",
      ruleSetNotAdmitted:
        "Không thể dùng phiên bản pháp lý đó cho đánh giá. Hãy chọn phiên bản khác.",
      planExpired: "Bản xem trước đã hết hạn. Hãy xem trước lại để tiếp tục.",
      planNotFound: "Không tìm thấy bản xem trước. Hãy xem trước lại để tiếp tục.",
      planChanged: "Bản xem trước đã thay đổi. Hãy xem trước lại để tiếp tục.",
      unmappedNotAcknowledged:
        "Hãy xác nhận bạn đã hiểu những quy tắc nào sẽ không được đánh giá.",
      conflict:
        "Yêu cầu này đã được dùng cho một lượt đánh giá lại khác. Hãy xem trước lại để tiếp tục.",
      paymentRequired:
        "Số dư của bạn không đủ để bắt đầu đánh giá. Hãy nạp thêm rồi thử lại.",
      invalidRequest: "Lựa chọn chưa hợp lệ. Hãy xem lại rồi thử lại.",
      generic: "Đã xảy ra lỗi. Hãy thử lại sau ít phút.",
    },
  },
};
