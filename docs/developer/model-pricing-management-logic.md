# Logic quản lý Model pricing

Tài liệu mô tả hành vi hiện tại của trang `/admin/pricing` và phần backend liên quan sau đợt sửa logic ngày 05/12/2026. Đây là biểu giá tính credit của LCSP; thông tin kết nối, API key và model mặc định được quản lý ở AI configuration.

## 1. Hai loại bản ghi, một tab lịch sử

| Thành phần | Lưu gì | Có thay đổi không? |
| --- | --- | --- |
| `CustomerModelTariffSnapshot` | Phiên bản đơn giá, các chính sách token, model/provider, người và thời điểm công bố | Không sửa/xóa snapshot đã tạo; thay giá bằng một phiên bản mới |
| `CustomerModelTariffAssignment` | Snapshot được áp dụng từ lúc nào đến lúc nào, phiên bản bản ghi, liên kết lịch tiếp theo và thời điểm hủy | Có thể cắt/nối thời gian hoặc hủy theo các quy tắc bên dưới |

Mỗi lần tạo giá qua UI sẽ tạo một snapshot và một assignment trong cùng giao dịch. Một snapshot có thể được tham chiếu bởi nhiều khoảng áp dụng qua API kỹ thuật, nên số lượng hai loại bản ghi không bắt buộc bằng nhau.

Không tạo thêm bảng trong đợt sửa này. Ví, ledger và các bản ghi sử dụng model vẫn tách khỏi việc quản lý giá.

## 2. Chức năng hai tab

| Tab | Hiển thị | Thao tác |
| --- | --- | --- |
| Current prices | Giá hệ thống chọn cho từng model tại thời điểm đọc; Input/Output, phiên bản và tình trạng có/thiếu giá | Add price khi thiếu giá; Change price khi đã có giá; Inspect |
| Price history | Model/provider, phiên bản giá, Input/Output, trạng thái và khoảng áp dụng UTC | Inspect; Hủy lịch áp dụng với các khoảng tương lai |

History ghép assignment với đúng snapshot bằng ID, không lấy giá hiện tại thay cho giá lịch sử. Một snapshot chưa có assignment vẫn được giữ trong lịch sử với trạng thái chưa có lịch áp dụng; không tự lấy ngày công bố làm ngày hiệu lực.

Bảng có phân trang 20 bản ghi và bộ lọc provider/model/scope/trạng thái. Màn hình hẹp dùng thẻ. Chi tiết lưu đầy đủ các mức giá, chính sách, lý do, thời điểm công bố và tham chiếu kỹ thuật. Tab được giữ sau reload; bookmark Effective periods cũ chuyển đến Price history.

Nút Refresh tải lại thời điểm/giá từ server. Trang không phải luồng cập nhật thời gian thực liên tục; khi để trang mở qua một mốc đổi giá, Refresh để xem dữ liệu mới. Runtime tự chọn theo thời gian database, không phụ thuộc tab đang mở.

## 3. Ai được quản lý giá?

- Chỉ Admin được đọc/ghi các endpoint quản trị giá.
- Backend kiểm tra quyền; ẩn nút trên UI không thay thế kiểm tra này.
- Người thực hiện lấy từ phiên đăng nhập, không nhận `actorId` do browser tự gửi.
- Payload được validate nghiêm ngặt; trường ngoài hợp đồng bị từ chối.
- Đây là biểu giá toàn hệ thống, không phải giá thuộc riêng một customer.

## 4. Đơn vị và các loại token

UI nhập **credit trên 1.000.000 token**, tối đa 6 chữ số thập phân. Ví dụ nhập `2010` nghĩa là 2.010 credit/1M token, không phải 2.010 USD và không phải 2.010 credit/request.

`1 credit = 1.000.000 microcredits`. Backend lưu/tính bằng số nguyên và BigInt để không mất độ chính xác. Giá `0` là giá bằng không có chủ đích; ô trống không được mặc nhiên coi là giá 0.

| Mức giá | Dùng cho |
| --- | --- |
| Input | Token đầu vào chưa được ghi nhận trong các bucket cache riêng |
| Output | Token đầu ra theo usage chuẩn hóa |
| Cache read | Token được đọc lại từ cache |
| Cache write chung | Token ghi cache khi provider chỉ trả tổng |
| Cache write 5 phút | Token ghi cache có phân loại TTL 5 phút |
| Cache write 1 giờ | Token ghi cache có phân loại TTL 1 giờ |
| Reasoning | Token reasoning khi chính sách yêu cầu tính riêng |

Bảng giá không tự suy ra chi phí từ số tiền mua API key hoặc tự lấy giá USD của nhà cung cấp. Admin nhập biểu giá bán credit của hệ thống.

## 5. Giá cache ghi: mặc định chung, tùy chọn giá riêng

### Không bật giá riêng theo TTL

Nhập một giá cache ghi chung. Khi lưu, hệ thống gửi rõ ba giá bằng nhau: tổng, 5 phút và 1 giờ. Vì vậy provider trả tổng hoặc trả phân loại TTL đều có mức giá để tính.

Ví dụ nhập `9`: cả ba mức đều là 9 credit/1M token. Không để giá TTL cũ âm thầm ghi đè giá chung.

### Bật “Dùng giá riêng theo thời hạn cache ghi”

Nhập giá cho những bucket muốn thu phí. Giá chung, 5 phút hoặc 1 giờ có thể để trống; bucket tương ứng được tính 0 phí. Provider trả dạng nào thì dùng đúng giá của dạng đó, không tự lấy giá chung bù cho TTL đã để trống khi bật override.

Ví dụ: chung `9`, 5 phút `7`, 1 giờ `8`:

- Usage chỉ có tổng cache ghi: dùng `9`.
- Usage có phân loại TTL: dùng `7` cho phần 5 phút và `8` cho phần 1 giờ; không cộng thêm tổng lần nữa.

Khi mở sửa giá đã có mức TTL riêng khác giá chung, form bật chế độ riêng và điền đúng các mức hiện có để không làm mất chính sách cũ khi chỉ sửa Input/Output.

Muốn đổi tất cả về một mức: tắt chế độ giá riêng và sửa giá chung. Các draft TTL đang ẩn không chặn validate và không được gửi làm giá riêng. Màn xác nhận luôn hiển thị cả ba giá thực tế sẽ lưu.

## 6. Chính sách token khi để trống

Với một giá mới:

- Input và Output phải được nhập, có thể là `0`.
- Cache read, cache write và từng TTL để trống là chủ ý không thu phí phần đó. Usage vẫn được giữ đầy đủ trong receipt.
- Reasoning để trống mặc định là đã tính trong Output; không cộng phí reasoning lần nữa.
- Nếu policy là tính riêng nhưng giá reasoning để trống, phần phí reasoning riêng là 0. Giá Input/Output và các policy kế thừa từ Output vẫn áp dụng như đã cấu hình.

Khi sửa giá cũ, chính sách của những bucket không thay đổi được giữ lại. API hỗ trợ tính riêng, dùng giá Output, đã nằm trong Output hoặc không tính phí. Giá trị lưu trữ legacy `UNSUPPORTED` được giữ để tương thích nhưng hiện có nghĩa “Không tính phí”, không làm chặn usage khác 0.

Không tạo hồ sơ đối soát chỉ vì giá một bucket phụ bị bỏ trống: phần đó bằng 0, các phần đã đặt giá vẫn tính bình thường. Thiếu toàn bộ snapshot/bảng giá model, thiếu usage bắt buộc, usage không hợp lệ hoặc callback xung đột vẫn dùng luồng kiểm tra/đối soát hiện có. Không sửa receipt hay ledger đã quyết toán trước đó, không tự đóng các hồ sơ lịch sử đang chờ.

## 7. Chọn ngày hiệu lực

UI chỉ có **From**, không có ô **To**:

1. **Áp dụng ngay:** backend chọn thời gian database sau khi đã lấy các khóa cần thiết.
2. **Hẹn giờ:** Admin nhập ngày/giờ theo múi giờ hiển thị ở form; request chuyển thành ISO UTC.

Giá mới không được bắt đầu trong quá khứ. Nếu thời điểm hẹn đã đi qua trong lúc request chờ khóa, backend từ chối. Không dùng đồng hồ browser hoặc thời gian bắt đầu transaction cũ để cấp hiệu lực sau khi chờ khóa.

Khoảng giá dùng quy tắc `[From, To)`: có hiệu lực tại From, hết hiệu lực đúng tại To. To trống nghĩa là chưa có ngày kết thúc.

Backend vẫn có trường To trong hợp đồng API để xử lý khoảng hữu hạn, nhưng UI quản trị không yêu cầu Admin nhập trường này.

## 8. Tạo giá và xác nhận

1. Mở Add price/Change price, chọn hoặc xác định model đã cấu hình và đang được bật.
2. Nhập giá, thời điểm áp dụng, lý do; chọn khoảng cần thay thế nếu có.
3. Apply price/Schedule price chỉ validate và mở bước Review, chưa ghi DB.
4. Review hiển thị giá cũ/mới của các bucket, model, thời gian và lý do. Nếu khoảng đang sửa có ngày kết thúc, review thể hiện ranh giới cần giữ lại.
5. Back giữ draft để sửa tiếp. Confirm mới gửi lệnh lưu.
6. Backend kiểm tra model hợp lệ, scope, đơn giá, thời gian và xung đột; snapshot, assignment và audit cùng commit hoặc rollback.
7. Sau thành công, UI đóng form và tải lại giá/lịch sử.

Không cho hai khoảng chưa hủy chồng lấn trong cùng một scope. Hai khoảng nối nhau đúng tại cùng mốc kết thúc/bắt đầu là hợp lệ.

## 9. Đổi giá đang áp dụng

### Chưa có lịch tiếp theo

Ví dụ A đang áp dụng từ ngày 1 đến vô hạn. Tạo B từ ngày 10, chọn thay thế A:

| Giá | Khoảng sau khi lưu |
| --- | --- |
| A | Ngày 1 đến trước ngày 10 |
| B | Từ ngày 10, chưa có ngày kết thúc |

A vẫn ACTIVE trước ngày 10, không bị đánh dấu hết hiệu lực ngay lúc Admin lên lịch B.

### Đã có lịch tiếp theo

A đang áp dụng; B đã được hẹn bắt đầu ngày 10. Ngày 5 Admin muốn đổi giá hiện tại thành C:

| Giá | Khoảng sau khi lưu |
| --- | --- |
| A | Ngày 1 đến trước ngày 5 |
| C | Ngày 5 đến trước ngày 10 |
| B | Vẫn bắt đầu ngày 10 |

Không bắt Admin hủy B chỉ để sửa giá trong khoảng còn lại của A. C giữ ranh giới/liên kết đến B; không tự kéo dài C đè lên B. Nếu request muốn vượt quá cuối khoảng đang thay thế thì bị từ chối.

Snapshot A không bị sửa; hệ thống tạo snapshot mới cho C và điều chỉnh các assignment.

## 10. Trạng thái trong lịch sử

| Trạng thái | Điều kiện |
| --- | --- |
| SCHEDULED / Sắp áp dụng | Chưa hủy và From nằm sau thời gian tham chiếu |
| ACTIVE / Đang hiệu lực | Chưa hủy, From đã đến và To chưa đến hoặc chưa có To |
| SUPERSEDED / Đã thay thế | Khoảng áp dụng đã kết thúc; trạng thái này cũng dùng cho khoảng tự hết hạn |
| CANCELLED / Đã hủy | Bản ghi có thời điểm hủy |

Có liên kết lịch tiếp theo không làm khoảng hiện tại trở thành SUPERSEDED sớm. Trạng thái được suy ra từ dữ liệu và thời gian database; không cần cron cập nhật từng bản ghi khi đến hạn.

## 11. Hủy lịch áp dụng

- Chỉ được hủy khoảng có From còn nằm trong tương lai khi backend kiểm tra sau scope lock.
- UI yêu cầu xác nhận; backend kiểm tra phiên bản bản ghi để ngăn hủy một lịch đã thay đổi mà Admin chưa xem lại.
- Không hard-delete snapshot hay assignment. Bản ghi ở lại lịch sử với trạng thái CANCELLED và không còn được chọn để tính giá.
- Hủy lặp lại là replay không ghi thêm lần nữa.

Nếu A đã bị cắt ngắn để nhường cho B: hủy B sẽ nối A qua đúng phần thời gian B từng chiếm. Nếu còn C bắt đầu sau B, A chỉ được nối đến C; C giữ nguyên.

Nếu B là lịch đầu tiên và chưa có giá trước đó, hệ thống chỉ hủy B, không tự tạo một mức giá thay thế. Model có thể tiếp tục thiếu giá cho đến khi Admin đặt giá hợp lệ.

Hủy target và nối predecessor là một transaction. Nếu bất kỳ bước nào lỗi thì cả hai cùng rollback. Giá đã bắt đầu hiệu lực không thể hủy bằng thao tác này; muốn thay đổi thì tạo phiên bản mới từ hiện tại/tương lai.

## 12. Hệ thống chọn giá nào để tính phí?

Trong luồng customer, model phải thuộc tập model được phép sử dụng. Với các khoảng chưa hủy và đang hiệu lực tại thời gian xét, thứ tự ưu tiên là:

1. Giá chính xác theo provider + model (`EXACT_MODEL`).
2. Giá mặc định của provider (`PROVIDER_DEFAULT`).
3. Giá mặc định toàn hệ thống (`GLOBAL_DEFAULT`).

Nếu không có giá hợp lệ thì không tự tạo giá 0. Customer admission bị từ chối trước khi gọi provider.

UI thêm/đổi giá hiện tạo giá chính xác theo model. Các mặc định provider/global được backend hỗ trợ và được giữ trong lịch sử, nhưng không phải một form chỉnh mặc định riêng trên trang hiện tại.

## 13. Công thức tính phí và ảnh hưởng tới ví

Các bucket usage phải theo hợp đồng chuẩn hóa, tránh đếm trùng cache tổng với các phần TTL. Với những policy có tính phí:

```text
microcredits = floor((
  input × inputRate
  + output × outputRate
  + cacheRead × cacheReadRate
  + cacheWriteChargeNumerator
  + reasoningChargeNumerator
) / 1.000.000)
```

Rate trong công thức là **microcredits/1M token**, không phải số credit đang nhập trên form. Việc đổi credit sang microcredits diễn ra chính xác một lần. Tổng được cộng bằng BigInt rồi chia một lần, không làm tròn riêng từng bucket.

Cache ghi dùng tổng hoặc phân loại TTL, không cộng cả hai. Nếu provider gửi cả tổng lẫn phân loại, tổng phải khớp tổng các phần. Reasoning đã nằm trong Output thì không cộng thêm; policy tính riêng mới có phần reasoning riêng.

Tạo/đổi/hủy giá không trực tiếp trừ ví. Khi customer được cấp admission, hệ thống ghim snapshot giá cho invocation đó; settlement tính theo snapshot đã ghim. Đổi giá sau đó không tính lại các lượt gọi cũ, không sửa ledger đã có và không tự sửa những invocation cũ đang chờ xử lý pricing.

`MODEL_USAGE_DEBIT` là cấu hình riêng của billing: ON thực hiện trừ ví theo flow settlement, SHADOW phục vụ quan sát mà không trừ ví như ON, OFF không bật debit. Lưu giá không tự thay đổi chế độ này.

## 14. Retry, xung đột và lỗi

- Tạo giá dùng idempotency key và fingerprint do server tính. Cùng key/cùng request replay kết quả đã có; cùng key/khác nội dung bị từ chối.
- Form giữ key khi retry cùng payload; payload đã sửa dùng key mới. Backend vẫn cho replay một lần lưu thành công dù thời điểm hiệu lực của nó đã đi qua.
- Hủy dùng ID + expectedVersion; phiên bản cũ hoặc lịch đã bắt đầu bị từ chối, lịch đã hủy được trả lại mà không ghi trùng.
- Scope lock tuần tự hóa các thao tác cùng scope; kiểm tra thời gian mới diễn ra sau khi chờ khóa.
- Xung đột khoảng, model không hợp lệ, đơn giá không đủ, thời gian sai hoặc lỗi lưu đều không được biến thành giá miễn phí.
- UI giữ dữ liệu để sửa/thử lại và dùng thông báo dịch; backend trả problem envelope, không đưa SQL/stack trace ra client.

## 15. Các endpoint chính

Tất cả các endpoint sau yêu cầu Admin; Next BFF dùng tiền tố `/api` trước đường dẫn NestJS.

| Endpoint NestJS | Mục đích |
| --- | --- |
| `GET /admin/billing/model-pricing` | Overview, coverage, assignments và snapshots |
| `GET /admin/billing/model-pricing/snapshots/:id` | Đọc một snapshot lịch sử |
| `POST /admin/billing/model-pricing/snapshots` | Flow UI chính: tạo giá mới và khoảng hiệu lực, có thể thay thế khoảng cũ |
| `POST /admin/billing/model-pricing/assignments/:id/cancel` | Hủy khoảng giá tương lai |
| `POST /admin/billing/model-pricing/preview` | Tính thử theo usage/giá, không trừ ví |
| `POST /admin/billing/model-pricing/assignments/:id/supersede` | API kỹ thuật thay thế assignment bằng một snapshot có sẵn, có fingerprint/version guards; không phải flow thêm/đổi giá của UI hiện tại |

Không có endpoint hard-delete giá. Không có workflow draft để Admin phải lưu nháp rồi publish trên UI hiện tại.


API `supersede` kỹ thuật giữ quy tắc chỉ thay thế một assignment chưa có successor. Flow UI dùng `POST snapshots` để chỉnh khoảng hiện tại có lịch tiếp theo, với giới hạn To được giữ lại như mục 9. Không cần dùng endpoint kỹ thuật này để thao tác hàng ngày trên UI.
