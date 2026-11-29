import type { CommonMessages } from "../../types.ts";

export const viCommon = {
  actions: {
    signIn: "Đăng nhập",
    verifyEmail: "Xác minh email",
    acceptInvite: "Chấp nhận lời mời",
    contactOwner: "Liên hệ chủ tổ chức",
    waitAndRetry: "Chờ và thử lại",
    reauthenticate: "Xác nhận lại quyền truy cập",
    verifyMfa: "Xác thực mã hai bước",
    retryRecovery: "Yêu cầu liên kết khôi phục mới",
    none: "Không cần hành động"
  },
  states: {
    loading: { description: "Giữ nguyên bố cục trong khi đang tải bản ghi." },
    empty: {
      title: "Chưa có dữ liệu",
      description: "Các bản ghi sẽ xuất hiện tại đây khi có sẵn."
    },
    filtered: {
      title: "Không có bản ghi phù hợp",
      description: "Hãy thử tìm kiếm khác hoặc xóa các bộ lọc đang áp dụng.",
      action: "Xóa bộ lọc"
    },
    error: {
      title: "Không thể tải kết quả",
      description: "Kết quả đã lưu gần nhất không bị thay đổi. Hãy thử tải lại.",
      action: "Thử lại"
    },
    stale: {
      description: "Đang hiển thị kết quả thành công gần nhất. Làm mới để kiểm tra cập nhật.",
      action: "Làm mới"
    }
  }
} as const satisfies CommonMessages;
