# Biên lai kiểm chứng Billing ON local — 04/12/2026

Cập nhật: **11:59:26 4/12/26** (giờ Việt Nam). Trạng thái assessment: **PAUSED / PAUSED**. Không đồng nghĩa đã hoàn tất báo cáo tuân thủ.

## Phạm vi và dữ liệu

- Worktree: LCSP-worktree; DB kiểm chứng duy nhất: 127.0.0.1:5432/lcsp_local. Không chạy test:e2e/reset DB.
- Customer: billing-nghi-1796274258452@lcsp.local; ví 5a05ebda-cdcd-4751-884e-7534d9f12663, cutover chuẩn lên accounting version 2, không thay số dư.
- Assessment: dd6d28c0-0b30-49ae-b426-c4ddcb397530; tên Billing ON local smoke 2026-12-04.
- Repo: tkhudson/AI-Powered-Customer-Support-Chatbot; commit 65e8ffcfefb3b097dbe876ecbcfa9b8af4e8e94b; snapshot b52c4e8b-a6bb-468f-869b-c82a209692b1.
- Rule set: 5d3fb8ae-4289-4ded-94b2-68244b9681b8, gồm 3 rules; audit request 64bddc27-8fe2-43d4-aa27-c5e5f7b78ef5.
- Model: claude-sonnet-4-6, endpoint https://api.nghimmo.com, model/key lấy từ Admin. Không thay giá, model hoặc key trong lượt chạy.
- MODEL_USAGE_DEBIT=ON; PROVIDER_RECONCILIATION_AUTOMATED_RELEASE=OFF; usage thiếu không được ước lượng (LCSP_DEV_ESTIMATE_MISSING_USAGE=0).
- Câu trả lời về Công ty Demo Support là dữ liệu giả lập do user yêu cầu để test Billing, không phải fact về tổ chức thật hay xác nhận tuân thủ pháp lý.

## Kết quả đối soát tại thời điểm chụp

| Chỉ số                                              | Kết quả               |
| --------------------------------------------------- | --------------------- |
| Số receipt settlement ON                            | 44                    |
| Số dư ban đầu                                       | 1000000 credits       |
| Tổng đã trừ                                         | 317691.966438 credits |
| Số dư hiện tại                                      | 682308.033562 credits |
| Tổng input đã báo                                   | 2810821 tokens        |
| Tổng output đã báo                                  | 37934 tokens          |
| Cache read / write đã báo                           | 268767 / 0 tokens     |
| Giá tính lại bằng canonical calculator khớp receipt | PASS                  |
| Mỗi receipt chỉ có 1 ledger debit đúng giá          | PASS                  |
| Số dư trước − sau = tổng receipt debit              | PASS                  |
| Số dư ví = tổng ledger                              | PASS                  |

Các phép đối soát đọc cùng transaction RepeatableRead. Giá tính lại bằng calculateMicrocreditCharge từ shared contracts và snapshot bất biến ghim trên từng admission; không tính theo FX/markup tại runtime. Chỉ tổng hợp receipt SETTLEMENT; không SUM telemetry thành tiền đã trừ. Call IN_FLIGHT chưa có receipt không nằm trong tổng này.

## Replay và Continue

- Settlement admission 8c547fcf-6a74-4d91-98f5-9dbc152ddb8b, receipt 2fcf9f75-a981-40d8-8dad-82e3b4a5fe40: gửi lại **2 lần** bằng đúng payload có fingerprint khớp biên lai. Cả hai trả 200/SETTLED/ON và cùng settledAt; ledger vẫn 1 dòng, delta -3173070780 microcredits. Không gọi lại provider cho phép thử này.
- Câu hỏi e11c5534-f516-472e-98fd-89fb3209f4bf: trả lời giả lập qua API Customer, được RESOLVED, case revision 0 → 1, resumed=true. Đây là Continue qua luồng trả lời/checkpoint thật.
- Gửi lại chính câu trả lời và idempotency key: API trả replayed=true, resumed=false, cùng factId 59bfa59f-d487-4bd5-a82b-0231d45ecfda; không tạo resume trùng.
- Các calls mới sau Continue được tính phí bình thường; không gọi chúng là double-debit của calls cũ.

## Những vấn đề đã xử lý để chạy được

1. **Slot SHADOW cũ:** hồ sơ recon-inv-4bd18b92-4c66-4971-a690-090292163ef6 giữ slot. Theo lựa chọn của user, Admin đóng thủ công qua API, có audit rationale/idempotency key. Không có receipt/usage xác minh; quyết định không truy thu, không xác nhận giả rằng provider đã chứng minh zero usage. Giữ nguyên hồ sơ và số dư.
2. **GitHub CLI mất khỏi cache:** repository-connection trả 503 PROVIDER_CLIENT_UNAVAILABLE. Bootstrap chính thức của repo khôi phục CLI 2.98.0 và restart riêng API; sau đó kết nối/snapshot thành công. Không hạ version guard.
3. **Runtime không báo capacity:** langgraph dev trả claim 429 ASSESSMENT_ROOT_CAPACITY_UNAVAILABLE. Khởi động LCSP native runtime hiện có (server + bridge), checkpoint PostgreSQL lcsp_local, báo tài nguyên macOS thực; capacity cho phép 1 Root. Không tắt capacity hay giả lập số liệu. Phát lại nguyên payload của Root command chưa claim, giữ nguyên business idempotency.
4. **Catalog chờ localization:** 9 trường concept/legalIntent/title của 3 rules chưa được duyệt ngôn ngữ. Đã đọc từng trường, duyệt nguồn VI và công bố đúng nguyên văn/hash gốc qua Admin APIs. Catalog VI sau đó trả 200; không dịch, không sửa canonical legal content và không bật worker dịch toàn cục. Các nội dung khác/ngôn ngữ EN không được tự đánh READY.

## Chi tiết từng call đã quyết toán

Đơn vị cột cuối: credits. Cache là số worker nhận và xác minh trong usage; số 0 không chứng minh cách provider tự hạch toán cache nội bộ.

| #   | Invocation                               |  Input | Output | Cache read | Cache write | Debit credits | Đối soát |
| --- | ---------------------------------------- | -----: | -----: | ---------: | ----------: | ------------: | -------- |
| 1   | inv-372649c7-5619-4d03-9032-28f23bfbe8a3 |  30072 |     33 |          0 |           0 |    3173.07078 | PASS     |
| 2   | inv-3ace166e-8b30-4af3-a5de-27de6a2ac61b |  39600 |    271 |          0 |           0 |     4297.8177 | PASS     |
| 3   | inv-57ed904a-382a-4905-a94f-e8d8a88732e1 |  40861 |    375 |          0 |           0 |    4484.71584 | PASS     |
| 4   | inv-a776d877-f3bb-45be-9f1a-e207dd5b87a2 |  85484 |    482 |          0 |           0 |    9223.59636 | PASS     |
| 5   | inv-606fcdb3-f633-4b7a-940f-59f115a8b9d6 |  89644 |    546 |          0 |           0 |    9693.72756 | PASS     |
| 6   | inv-643a276e-166d-481d-a906-17782fd6b9db |  91280 |    190 |          0 |           0 |     9678.6162 | PASS     |
| 7   | inv-b3b480ef-98a5-4f29-8443-cd4e2172ba9a | 100124 |    348 |          0 |           0 |   10689.60816 | PASS     |
| 8   | inv-e817f8bf-2a94-4112-ab64-cdca69e444b6 |  42473 |    150 |          0 |           0 |    4535.82162 | PASS     |
| 9   | inv-49992395-a080-42bc-9e44-aed759602a27 |  53289 |    358 |          0 |           0 |    5779.99026 | PASS     |
| 10  | inv-12661f6f-0750-46e3-81e7-9e9f753842ba |  97821 |    451 |          0 |           0 |   10501.97544 | PASS     |
| 11  | inv-21579be6-c816-440f-b91e-1a50089611ed |  77678 |    149 |          0 |           0 |    8229.70962 | PASS     |
| 12  | inv-5841a2a2-cb0f-4998-83aa-f0db11938ed6 |  99011 |    253 |          0 |           0 |   10522.96344 | PASS     |
| 13  | inv-32005129-3f88-4734-bb53-a741d118b288 |  59655 |    414 |          0 |           0 |     6477.4215 | PASS     |
| 14  | inv-a180610d-d466-4882-adf8-94b4a9c8c997 |  62858 |    833 |          0 |           0 |    7033.39362 | PASS     |
| 15  | inv-200933ee-9c59-4a7e-b564-18d2df8507b7 |  69717 |    892 |          0 |           0 |    7784.13438 | PASS     |
| 16  | inv-48230e04-7741-409b-bbcd-e2ed3db951d4 |  70006 |    228 |          0 |           0 |    7466.06124 | PASS     |
| 17  | inv-4cf6bfa9-fad9-4870-9fa4-9760443525ad | 108220 |    361 |          0 |           0 |    11546.0235 | PASS     |
| 18  | inv-d751322d-16b4-47ba-b5df-953ee1f12b4d |  56737 |    487 |          0 |           0 |    6209.50968 | PASS     |
| 19  | inv-96fdb889-f8f7-4de1-a455-3a3903ac5395 |  59161 |   1676 |          0 |           0 |    7087.75254 | PASS     |
| 20  | inv-d00def67-9396-4d86-aa81-b3210c17a917 |  66009 |   1739 |          0 |           0 |    7839.43776 | PASS     |
| 21  | inv-0ffce80f-d40e-4671-af39-91a67cd5b148 |  34219 |   1116 |      38781 |           0 |   4583.474874 | PASS     |
| 22  | inv-a74cc039-22ef-400d-a37a-e4c7e3d5a692 |  79916 |    551 |          0 |           0 |    8675.49474 | PASS     |
| 23  | inv-e132e1c7-d857-4b83-8392-342223705132 |  60781 |    483 |      38781 |           0 |   7038.756054 | PASS     |
| 24  | inv-2d96da38-583a-41ad-9efe-e5baf3ffdd80 |  19590 |     49 |          0 |           0 |     2081.4849 | PASS     |
| 25  | inv-3b041b81-601a-4926-9746-e0e7a432edc0 | 103160 |    881 |          0 |           0 |    11287.8711 | PASS     |
| 26  | inv-aeecc620-3882-4d5a-85ac-0cd49ad890c2 |  10833 |   1687 |      38781 |           0 |   2428.951734 | PASS     |
| 27  | inv-9deeedbd-f177-43fc-b5d0-8357038d6dff |  18381 |    572 |      38781 |           0 |   2635.998354 | PASS     |
| 28  | inv-693531bf-b19d-4ca5-b1eb-dab59a0c1771 |  68365 |    541 |          0 |           0 |     7458.0858 | PASS     |
| 29  | inv-3ad3aa91-2f34-4484-92ab-ef06e46c77e2 |  73562 |    133 |          0 |           0 |    7789.38138 | PASS     |
| 30  | inv-1880fc22-ea6f-4dd5-a6f8-8b17f716771e | 103589 |    467 |          0 |           0 |   11115.66456 | PASS     |
| 31  | inv-23baacdd-93c6-4487-ad21-457ae08711fa |  19135 |   3748 |          0 |           0 |     3974.6025 | PASS     |
| 32  | inv-a4e048e0-f157-4efd-bff4-235dd9f67f80 | 111875 |   1655 |          0 |           0 |     12608.541 | PASS     |
| 33  | inv-850d3063-92d3-465b-ae8d-5976c84f6f54 | 119930 |     66 |          0 |           0 |    12620.0844 | PASS     |
| 34  | inv-793d443e-2655-42e1-8a28-01ee57a6fb35 |  19193 |   5288 |          0 |           0 |    4788.72702 | PASS     |
| 35  | inv-a793789a-e23a-4aed-bd2c-dbf73c3fa81f | 103725 |    260 |          0 |           0 |    11021.3235 | PASS     |
| 36  | inv-19b75e65-58f2-40b7-8202-ef366d787f67 |  18370 |     46 |          0 |           0 |      1951.884 | PASS     |
| 37  | inv-9dad641d-8241-4b5e-808f-2ece059d43e8 |  94349 |    471 |          0 |           0 |   10148.11776 | PASS     |
| 38  | inv-d2c67ed3-9996-4c34-9227-98f4886ed1ae |  59547 |   1699 |      37881 |           0 |   7537.850694 | PASS     |
| 39  | inv-4d7d02c4-0bde-425f-ab82-78a2b67bec1f |  73201 |   2941 |      37881 |           0 |   9622.378854 | PASS     |
| 40  | inv-d48b12f4-4e3a-4109-a870-7e78164e69ea |  22421 |    269 |      37881 |           0 |   2891.527254 | PASS     |
| 41  | inv-2f37e7aa-1dc3-4aaa-9a4f-e908b0482c60 |  36735 |     46 |          0 |           0 |     3879.1071 | PASS     |
| 42  | inv-d017d050-52ea-44da-99ad-99a97f03719f |  36965 |     46 |          0 |           0 |     3903.2433 | PASS     |
| 43  | inv-7d353957-1a67-4955-b796-c1e137ddbf6f |  61262 |    358 |          0 |           0 |    6616.67688 | PASS     |
| 44  | inv-8b9359b4-b375-4695-8c17-608d3b66ca38 |  62017 |   4325 |          0 |           0 |    8777.39148 | PASS     |

## Kết luận và giới hạn

- **DONE — kiểm chứng Billing local:** 44 calls SETTLED/ON; không còn admission IN_FLIGHT hoặc unresolved của assessment này. Usage → receipt → ledger → wallet khớp; settlement replay và replay câu trả lời không tạo trừ tiền/Continue trùng.
- User yêu cầu kết thúc lượt kiểm chứng; đã gọi API Customer stop, request c22d0a49-3801-4a61-90d2-f2adb9f42e01. Runtime và lifecycle xác nhận PAUSED. Audit vẫn RUNNING trong dữ liệu để tiếp tục sau này; không giả lập COMPLETED, không tạo báo cáo tuân thủ cuối.
- Tổng cuối: 317691.966438 credits đã trừ; 682308.033562 credits còn lại. Đây là số credit theo bảng giá của hệ thống, không phải hóa đơn USD do provider xác nhận.
- **Root cause — provider quá tải:** phản hồi model có nội dung “Server (đôi khi) quá tải vì số lượng người dùng lớn, vui lòng retry!” nhưng vẫn được trả dưới dạng câu trả lời thành công có usage. Các call #36, #41, #42 đều có output 46 tokens; phí cộng 9734.2344 credits. Agent nhận chat chưa hoàn thành nên tiếp tục vòng thực thi. Provider sau đó có trả tool calls trở lại; không khẳng định mọi call sau đó đều quá tải.
- **Fix / xử lý trong lượt này:** theo yêu cầu user, dừng qua API Customer; call đang chạy hoàn tất settlement trước khi PAUSED. Không xóa receipt, không bịa usage, không hoàn tiền hoặc sửa ledger thủ công. Chưa sửa production logic nhận diện thông báo quá tải.
- Độ trễ provider có call gần 10 phút. Cần làm rõ với provider việc trả thông báo quá tải trong response thành công và usage bị tính phí trước lượt chạy dài tiếp theo.
- Đây là kiểm chứng API + DB + worker thật. Chưa xác nhận browser end-to-end/report PDF, assessment tuân thủ hoàn tất hoặc toàn bộ gate vận hành.

Không chứa mật khẩu, session/capability token hoặc provider key. Không commit/push trong lượt kiểm chứng này.
