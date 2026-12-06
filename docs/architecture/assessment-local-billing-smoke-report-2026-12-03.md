# Biên lai lượt chạy Assessment để kiểm tra billing local

Ngày tổng hợp: 2026-12-03. Báo cáo này ghi lại lượt chạy **trước** khi chỉnh ngưỡng tóm tắt context. Môi trường là `LCSP-worktree` và PostgreSQL local `lcsp_local`, không phải deployment/database `lcsp_prod`. Không ghi API key, mật khẩu, prompt nhạy cảm hoặc URL có credentials.

## 1. Mục tiêu và cấu hình lượt chạy

- Mục tiêu: chạy một assessment mẫu để xem admission, usage receipt và cách tính credit hoạt động xuyên suốt. Nội dung trả lời assessment là dữ liệu giả lập để thử billing, không phải kết luận tuân thủ pháp lý.
- Assessment ID: `fe410704-9a7d-480a-aac8-0b70e7879a7c`.
- Route model trong worker: `anthropic-primary`, model `claude-sonnet-4-6`, qua proxy Anthropic-compatible đã cấu hình riêng. Không đưa khóa hoặc địa chỉ proxy có credentials vào tài liệu này.
- `MODEL_USAGE_DEBIT=SHADOW`: tính chi phí danh nghĩa, **không trừ ví**. Sau lượt chạy, `LCSP_DEV_ESTIMATE_MISSING_USAGE` đã được đặt về `0`; không dùng ước lượng usage thiếu bằng chứng cho lần đo tiếp theo.
- Giá được dùng cho lượt local là tariff có hiệu lực được admission ghim trong `lcsp_local`. Giá input tương ứng `104.940.000.000` microcredits/1 triệu token, output `524.700.000.000` microcredits/1 triệu token; cache read `10.494.000.000` microcredits/1 triệu token. Các số này bắt nguồn từ [bảng giá nháp G-01](assessment-prompt8-g01-g04-evidence-2026-11-28.md), không chứng minh chi phí thực trả cho proxy và không chứng minh tariff đã publish trên `lcsp_prod`.

## 2. Kết quả quan sát được

| Chỉ số                            |                                                   Kết quả | Giới hạn của bằng chứng                                                        |
| --------------------------------- | --------------------------------------------------------: | ------------------------------------------------------------------------------ |
| Usage receipts đã settle ở SHADOW |                                                        27 | Không có debit ví từ các receipt này.                                          |
| Tổng input tokens                 |                                        Khoảng 2,286 triệu | Số làm tròn từ biên lai lượt chạy.                                             |
| Tổng output tokens                |                                             Khoảng 12.874 | Số làm tròn từ biên lai lượt chạy.                                             |
| Tổng charge danh nghĩa            | `246.696.415.020` microcredits = `246.696,415020` credits | Là giá LCSP theo tariff local, không phải hóa đơn provider hay số VND đã thu.  |
| Cache hits                        |                          Không ghi nhận trong 27 receipts | Không suy ra proxy không hỗ trợ cache trong mọi trường hợp.                    |
| Input mỗi call                    |                  Tăng từ khoảng 30.000 lên 131.000 tokens | Cho thấy lịch sử/context lặp lại tăng dần; chưa có phép thử đối chứng sau sửa. |

Một request tiếp theo bị proxy trả **HTTP 402 do quota/allowance của phía cung cấp không đủ** khi input đã lớn. Đây không phải lỗi ví LCSP hết credit. Sau lỗi, một admission của lượt chạy được ghi `OUTCOME_UNKNOWN`, mở hồ sơ reconciliation và giữ exposure `244.266.739.200` microcredits. Không tự đánh dấu no-usage hoặc giải phóng slot khi chưa có bằng chứng đối soát. Khi kiểm tra local sau đó, toàn database có 3 admission `OUTCOME_UNKNOWN`; không quy cả 3 cho assessment này.

## 3. Vì sao chi phí danh nghĩa cao

**Đã quan sát:** nhiều physical model calls và tổng input lớn; output ít hơn input rất nhiều; cache read bằng 0 trong các receipt đã xem. Giá input local là 104.940 credits/1 triệu token. Vì vậy input là thành phần chính của khoản 246.696 credits danh nghĩa.

**Nguyên nhân kỹ thuật xác định trong source:** Assessment Root trước đây dùng trigger tóm tắt bằng 80% context window. Route khai báo cửa sổ 1 triệu token, nên trigger tương đương khoảng 800.000 token. Input từng call mới đạt khoảng 131.000 token thì chưa thể kích hoạt tóm tắt; lịch sử dài tiếp tục được gửi lại và tính phí ở các call sau.

**Chưa chứng minh:** bao nhiêu phần trăm chi phí sẽ giảm sau khi đổi trigger; liệu số lần model call, prompt/tool payload, cache của proxy hoặc giá proxy có tác động lớn hơn trong một assessment khác. Không coi mức 246.696 credits là chi phí chuẩn cho mọi assessment.

## 4. Các thay đổi sau lượt chạy

1. Thêm RED test cho ngưỡng Root: một route có context window 1 triệu token không được đợi đến 800.000 token mới tóm tắt. Giữ test regression trong `deepagents/tests/test_working_context_policy.py`.
2. Lần đầu đặt 40.000 token; sau phản hồi của chủ dự án, xác định mức này quá thấp khi chưa đo overhead của summarization. Đã thay bằng trigger **`min(100.000 token, 80% cửa sổ input nếu nhỏ hơn)`** riêng cho Assessment Root. Đây là ngưỡng **kích hoạt tóm tắt**, không phải hard cap output, tổng token hay số lần gọi model. Giá trị vẫn là mức thử nghiệm cần đo lại.
3. Giữ governed summarization và cơ chế bảo toàn các legal/fact/pin quan trọng; không thay đổi chính sách của Researcher và Rule Set Preparation.
4. Build lại image và restart Docker worker từ `LCSP-worktree`. Kiểm tra trong container cho route 1 triệu token cho kết quả `('tokens', 100000)`; worker đạt trạng thái `healthy`. Trước restart, kiểm tra local không có admission `ADMITTED` hoặc `IN_FLIGHT`; các hồ sơ `OUTCOME_UNKNOWN` được giữ nguyên.
5. Kiểm thử tại worktree: policy suite **12/12 PASS**, compaction/preservation suite chọn lọc **6/6 PASS**, business-logic docs **0 missing/invalid**, `git diff --check` sạch. Chưa commit hoặc push.

## 5. Vấn đề còn mở và phép thử tiếp theo

- **Chưa có số đo tiết kiệm thật.** Chạy một assessment mẫu ở `SHADOW` sau khi proxy có đủ quota; ghi input/output/cache tokens và charge của từng call, số lần compaction và token của chính call summarization. So sánh với baseline ở mục 2; nếu summary quá thường xuyên hoặc tổng token không giảm, điều chỉnh trigger theo số đo.
- **Provider 402:** kiểm tra allowance/quota ở phía proxy trước khi chạy lại. Không tăng số dư ví LCSP để chữa lỗi 402 do provider.
- **Unknown outcome:** đối soát các admission liên quan theo bằng chứng provider; không tự mở slot.
- **Billing ON:** chưa bật. Lượt SHADOW và việc tối ưu context không thay thế yêu cầu parity ví, tariff trên đúng database và kiểm tra debit/ledger. Thứ tự còn lại ở [kế hoạch ON](billing-model-usage-on-plan.md).

## 6. Phân biệt hai database

`lcsp_local` là nơi có lượt assessment và tariff local ở báo cáo này. `lcsp_prod` là database deployment khác; lần kiểm tra đọc trước đó chưa thấy `CustomerModelTariffSnapshot` hoặc `CustomerModelTariffAssignment` trên database đó. Không suy diễn bảng giá local tự xuất hiện ở prod.
