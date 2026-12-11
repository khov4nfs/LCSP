Skill errors giữ nguyên mã và requiredAction:
- SKILL_INPUT_INVALID: arguments không hợp lệ; FIX_ARGUMENTS.
- SKILL_NAME_NOT_ALLOWED: chọn từ list_preparation_skills; SELECT_ALLOWLISTED_SKILL.
- SKILL_LOCALE_MISMATCH: language khác trusted run; USE_TRUSTED_LOCALE.
- SKILL_FILE_MISSING: package approved chưa có; STOP_AND_REPORT.
- SKILL_FILE_DENIED: không truy cập được package; STOP_AND_REPORT.
- SKILL_CONTENT_INVALID: content rỗng hoặc invalid; STOP_AND_REPORT.
- SKILL_READ_UNAVAILABLE: lỗi I/O tạm thời đã phân loại, RETRY_ONCE_THEN_STOP.
- SKILL_READ_FAILED: không đọc được ở environment hiện tại, STOP_AND_REPORT.

