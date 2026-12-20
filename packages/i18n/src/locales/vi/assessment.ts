import type { AssessmentMessages } from "../../types.ts";

export const viAssessment: AssessmentMessages = {
  // The comparison copy describes scope, verdicts, candidate factors and source digests.
  comparison: {
    title: "So sánh đánh giá",
    subtitle:
      "Đối chiếu kết luận theo từng quy tắc và xem các kết quả có chung phạm vi.",
    previousLabel: "Đánh giá trước",
    currentLabel: "Đánh giá hiện tại",
    compliantOf: "{compliant}/{total} quy tắc tuân thủ",
    commit: "Commit {commit}",
    ruleSet: "Bộ quy tắc {version}",
    progressHeading: "Mức tuân thủ theo các quy tắc chung",
    emptyProgress: "Hai báo cáo không có quy tắc chung với kết luận áp dụng.",
    groupHeading: "Thay đổi theo nhóm quy tắc",
    ungrouped: "Chưa phân nhóm",
    improved: "Cải thiện",
    regressed: "Suy giảm",
    issueRemains: "Còn vi phạm",
    newRules: "Quy tắc mới",
    removedRules: "Quy tắc đã bỏ",
    notComparable: "Không thể so sánh",
    rulesHeading: "Kết luận theo quy tắc",
    // Verdict changes describe the recorded results without assigning a direction.
    verdictChanged: "Có thay đổi",
    verdictUnchanged: "Không thay đổi",
    // Group counts and rule details describe the same comparison presented in the summary.
    groupRuleCount: "{count} quy tắc",
    ruleDetails: {
      // Navigation and missing cells belong to the inline comparison workspace.
      selectRule: "Chọn một quy tắc để xem kết quả so sánh.",
      backToRules: "Quay lại danh sách",
      emptySection: "Phiên bản này không có thông tin cho mục này.",
      // Keep applicability findings distinct from compliance outcomes in the run comparison.
      criteria: "Kết quả kiểm tra tiêu chí",
      applicability: "Đối chiếu điều kiện áp dụng",
      notScored: "Quy tắc không áp dụng nên không chấm các tiêu chí tuân thủ.",
      missingInformation: "Thông tin còn thiếu",
      observedFacts: "Dữ kiện ghi nhận",
      applicabilityFinding: {
        ESTABLISHED: "Đã xác lập",
        REFUTED: "Đã bác bỏ",
        NOT_ESTABLISHED: "Chưa đủ căn cứ",
      },
      // An accepted decision can have been replaced since the comparison was loaded.
      liveLoadError: "Không tải được kết luận đã chấp nhận. Hãy làm mới bản so sánh nếu kết luận vừa thay đổi.",
      close: "Đóng chi tiết quy tắc",
      rule: "Nội dung quy tắc",
      rationale: "Giải thích kết luận",
      evidence: "Bằng chứng",
      // The comparison section presents the legal basis of the recorded outcome.
      citations: "Cơ sở pháp lý",
      evidenceLocationUnavailable: "Không có vị trí bằng chứng",
      noEvidence: "Quy tắc này chưa có bằng chứng được ghi nhận.",
      noCounterpart: "Phiên bản này không có quy tắc tương ứng.",
      // Compact badge for a rule absent from one version.
      noCounterpartBadge: "Không có quy tắc",
      noDecision: "Quy tắc này chưa có kết luận được chấp nhận.",
      unpublished: "Chi tiết sẽ có sau khi báo cáo chính thức được công bố.",
      loading: "Đang tải chi tiết quy tắc…",
      loadError: "Không tải được báo cáo của phiên bản này.",
      unavailable: "Báo cáo đã chốt không có chi tiết cho quy tắc này.",
    },
    progressBar:
      "{compliant} tuân thủ, {nonCompliant} không tuân thủ, {other} thiếu bằng chứng",
    emptyRules: "Không có kết luận quy tắc để hiển thị.",
    before: "Kết luận trước",
    after: "Kết luận hiện tại",
    pageLabel: "Trang {page}/{total}",
    previousPage: "Trang trước",
    nextPage: "Trang sau",
    transition: {
      IMPROVED: "Cải thiện",
      REGRESSED: "Suy giảm",
      UNCHANGED: "Không đổi",
      NEW_RULE: "Quy tắc mới",
      REMOVED_RULE: "Quy tắc đã bỏ",
      NOT_COMPARABLE: "Không thể so sánh",
    },
    detail: {
      ISSUE_REMAINS: "Còn vi phạm",
      EVIDENCE_RESOLVED: "Đã bổ sung đủ bằng chứng",
      EVIDENCE_GAP: "Thiếu bằng chứng",
    },
    reason: {
      NOT_RUN_BASE: "Đánh giá trước chưa có kết luận được chấp nhận",
      NOT_RUN_TARGET: "Đánh giá hiện tại chưa có kết luận được chấp nhận",
      APPLICABILITY_CHANGED: "Thay đổi phạm vi áp dụng",
      UNCERTAIN_VERDICT_SHIFT: "Chuyển giữa không tuân thủ và thiếu bằng chứng",
      SPLIT_OR_MERGED: "Quy tắc đã được tách hoặc gộp",
      LINEAGE_UNVERIFIED: "Liên kết quy tắc đang chờ quản trị viên xác minh",
    },
    relationship: {
      SPLIT: "Tách quy tắc",
      MERGED: "Gộp quy tắc",
      REPLACED: "Đề xuất thay thế",
      UNCHANGED: "Cùng quy tắc",
      MODIFIED: "Quy tắc đã sửa",
      NEW: "Quy tắc mới",
      REMOVED: "Quy tắc đã bỏ",
    },
    applicability: {
      BECAME_APPLICABLE: "Chuyển sang áp dụng",
      BECAME_NOT_APPLICABLE: "Chuyển sang không áp dụng",
    },
    verdict: {
      COMPLIANT: "Tuân thủ",
      NON_COMPLIANT: "Không tuân thủ",
      INSUFFICIENT_EVIDENCE: "Thiếu bằng chứng",
      NOT_APPLICABLE: "Không áp dụng",
      NOT_RUN: "Chưa đánh giá",
    },
    signal: {
      RULE_VERSION_CHANGED: "Đổi phiên bản quy tắc",
      RULE_CONTENT_CHANGED: "Đổi nội dung quy tắc",
      LEGAL_REQUIREMENTS_CHANGED: "Đổi yêu cầu pháp lý",
      LEGAL_CITATIONS_CHANGED: "Đổi trích dẫn pháp lý",
      REPLACED_VIA_LINEAGE: "Đã xác minh thay thế",
    },
    factor: {
      REPOSITORY: "Kho mã nguồn",
      LEGAL_SOURCE: "Nguồn pháp lý",
      RULE_SET: "Bộ quy tắc",
      BUSINESS_FACTS: "Thông tin nghiệp vụ",
      MODEL: "Mô hình",
      INSTRUCTION: "Hướng dẫn tác tử",
    },
    factorState: {
      CHANGED: "Có thay đổi",
      UNCHANGED: "Không đổi",
      UNKNOWN: "Chưa xác định",
    },
    attribution: {
      heading: "Yếu tố có thể liên quan",
      noCause:
        "Các khác biệt dưới đây có thể giúp giải thích thay đổi kết luận. Dữ liệu hiện có chưa xác lập quan hệ nhân quả.",
      sole: "{factor} là yếu tố duy nhất có ghi nhận thay đổi.",
    },
    scope: {
      heading: "Phạm vi so sánh",
      notEquivalent:
        "Hai báo cáo có phạm vi khác nhau hoặc chưa được xác nhận tương đương. Tỷ lệ chỉ tính trên các quy tắc chung có kết luận áp dụng.",
      onlyBase: "Chỉ thuộc phạm vi đánh giá trước",
      onlyTarget: "Chỉ thuộc phạm vi đánh giá hiện tại",
      differentRuleSet: "Hai đánh giá sử dụng các bộ quy tắc khác nhau.",
    },
    statutoryNotice:
      "Tỷ lệ tuân thủ không thay thế phân loại rủi ro theo quy định pháp luật.",
    lineage: {
      pending: "Số liên kết quy tắc đang chờ quản trị viên xác minh: {count}.",
    },
    digest: {
      label: "Mã kiểm chứng báo cáo và bản so sánh",
      previous: "Báo cáo trước",
      current: "Báo cáo hiện tại",
      lineage: "Liên kết quy tắc",
      comparison: "Bản so sánh",
      unpublished: "Chưa phát hành báo cáo (kết quả trực tiếp)",
    },
    provisionalNotice:
      "So sánh tạm thời: một hoặc cả hai đánh giá chưa phát hành báo cáo cuối cùng. Kết quả phản ánh các quy tắc đã chạy đến hiện tại; các quy tắc chưa chạy được hiển thị là Chưa chạy.",
    refresh: "Làm mới",
    sourceLive: "Kết quả chạy rule trực tiếp (chưa có báo cáo cuối)",
    sourceReport: "Báo cáo cuối đã phát hành",
    selector: {
      heading: "Chọn bản so sánh",
      baseLabel: "Bản gốc",
      targetLabel: "Bản đối chiếu",
      placeholder: "Chọn một đánh giá",
      swap: "Đổi chiều",
      submit: "So sánh",
      sameWarning: "Vui lòng chọn hai đánh giá khác nhau để so sánh.",
      emptyList: "Chưa có đánh giá nào để so sánh.",
      openPicker: "So sánh các bản",
      pickerSubtitle:
        "Chọn hai đánh giá bất kỳ—kể cả khi chưa hoàn tất báo cáo—để so sánh kết quả chạy từng quy tắc.",
    },
    export: "Tải JSON",
    compareAction: "So sánh",
    loadError: "Không thể tải bản so sánh đánh giá.",
    unavailable:
      "Cần có báo cáo cuối kỳ đã phát hành và được hỗ trợ cho cả hai đánh giá.",
    loading: "Đang tải bản so sánh đánh giá…",
    back: "Về đánh giá",
    retry: "Thử lại",
  },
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
      heading: "Chế độ chạy & kế thừa kết quả",
      description:
        "Chọn giữ lại kết quả các quy tắc còn hợp lệ từ phiên bản trước hoặc đánh giá lại toàn bộ từ đầu.",
      incremental: "Mang theo kết quả hợp lệ từ bản trước (Khuyên dùng)",
      incrementalHint:
        "Các quy tắc không bị ảnh hưởng giữ nguyên kết quả đã duyệt từ phiên bản trước; chỉ chạy lại các quy tắc bị ảnh hưởng hoặc chưa chạy.",
      full: "Đánh giá lại toàn bộ",
      fullHint:
        "Mọi quy tắc đã chọn đều được đánh giá lại từ đầu. Không tái sử dụng kết quả từ phiên bản trước.",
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
      runTimingHeading: "Thời điểm chạy các quy tắc bị ảnh hưởng",
      runTimingDeferredLabel: "Mang kết quả hợp lệ sang ngay, chạy các quy tắc bị ảnh hưởng sau (Mặc định)",
      runTimingDeferredBody:
        "Các quy tắc không đổi giữ nguyên kết quả trước đó. Các quy tắc bị ảnh hưởng sẽ chờ bạn nhấn chạy khi cần.",
      runTimingImmediateLabel: "Chạy các quy tắc bị ảnh hưởng ngay",
      runTimingImmediateBody:
        "Tạo phiên bản mới và bắt đầu đánh giá các quy tắc bị ảnh hưởng ngay lập tức.",
    },
    origin: {
      heading: "Được tạo từ một đánh giá trước đó",
      description: "{trigger}. Đánh giá tại ngày {date}.",
      commitChange: "{repository}: {previous} sang {target}",
      openOriginal: "Mở báo cáo gốc",
      deferredTitle: "Các quy tắc bị ảnh hưởng đang chờ chạy",
      deferredBody:
        "Các kết quả hợp lệ từ phiên bản trước đã được mang sang. Bạn có thể chạy lại các quy tắc bị ảnh hưởng bất cứ lúc nào.",
      runAffected: "Chạy các quy tắc bị ảnh hưởng",
      runningAffected: "Đang bắt đầu chạy...",
      runAffectedError: "Không thể bắt đầu chạy các quy tắc bị ảnh hưởng. Vui lòng thử lại.",
      historyHeading: "Các lần đánh giá lại từ đánh giá này",
      historyItem: "{trigger}, {date}",
      historyOpen: "Mở",
      triggers: {
        MANUAL_RERUN: "Chạy lại với cùng mã nguồn và phiên bản pháp lý",
        MANUAL_CODE_REASSESSMENT: "Mã nguồn mới, cùng phiên bản pháp lý",
        MANUAL_LEGAL_REASSESSMENT: "Cùng mã nguồn, phiên bản pháp lý mới",
        MANUAL_CODE_AND_LEGAL_REASSESSMENT: "Mã nguồn mới và phiên bản pháp lý mới",
        MONITORED_CODE_REASSESSMENT:
          "Giám sát phát hiện mã nguồn mới, cùng phiên bản pháp lý",
        MONITORED_LEGAL_REASSESSMENT:
          "Giám sát phát hiện phiên bản pháp lý mới, cùng mã nguồn",
        MONITORED_CODE_AND_LEGAL_REASSESSMENT:
          "Giám sát phát hiện mã nguồn mới và phiên bản pháp lý mới",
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
      // Hai trường hợp cần các bước xử lý khác nhau khi xác nhận.
      legalProjectionChanged:
        "Căn cứ pháp lý đã thay đổi. Hãy xem trước lượt đánh giá lại.",
      reviewNotAcknowledged:
        "Hãy xác nhận các quy tắc bị loại để rà soát pháp lý trước khi tiếp tục.",
      conflict:
        "Yêu cầu này đã được dùng cho một lượt đánh giá lại khác. Hãy xem trước lại để tiếp tục.",
      paymentRequired:
        "Số dư của bạn không đủ để bắt đầu đánh giá. Hãy nạp thêm rồi thử lại.",
      invalidRequest: "Lựa chọn chưa hợp lệ. Hãy xem lại rồi thử lại.",
      generic: "Đã xảy ra lỗi. Hãy thử lại sau ít phút.",
    },
  },
};
