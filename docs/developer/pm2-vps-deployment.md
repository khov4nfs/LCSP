# Deploy LCSP bằng PM2 trên VPS

Workflow **Deploy LCSP on VPS** chạy khi `main` nhận commit mới. Để chạy
thủ công, mở **Actions → Deploy LCSP on VPS → Run workflow** rồi chọn
`develop` hoặc `main`. GitHub cần có workflow trên nhánh mặc định
`develop` trước khi hiện nút **Run workflow**. Cả hai nhánh trỏ đến cùng
LCSP production trên VPS, nên chạy từ `develop` sẽ cập nhật production.

| Chế độ | Kết quả |
| --- | --- |
| `keep` | Mặc định cho mọi lần deploy. Giữ các kho dữ liệu đang cấu hình, chạy Prisma migrations và khởi động lại LCSP trên PM2. |
| `disk-only` | Báo cáo dung lượng filesystem, Docker, các thư mục lớn và tuổi của sandbox LCSP. Có thể chạy khi checkout bẩn hoặc dung lượng dưới ngưỡng. |
| `prune-images` | Chạy thủ công để gỡ image sandbox cũ và tag rollback, dọn image dangling và build cache không dùng, ghi dung lượng trước/sau. |
| `reset` | Chỉ chạy thủ công với xác nhận `RESET LCSP PRODUCTION`. Yêu cầu VPS có trình reset dành riêng cho LCSP. |

## Cấu hình GitHub và VPS

Trước khi triển khai API, đặt `AUDIT_EXPORT_DOWNLOAD_SIGNING_SECRET` trong
`.env.pm2` bằng giá trị ngẫu nhiên tối thiểu 32 byte (ví dụ tạo bằng
`openssl rand -hex 32`). API kiểm tra khóa này khi khởi động để bảo vệ URL
tải audit export; giữ nguyên khóa qua các lần deploy để URL đang còn hạn
không bị vô hiệu hóa ngoài ý muốn.

Workflow dùng lại GitHub secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY` và
`VPS_KNOWN_HOSTS` ở cấp repository hoặc Environment `production`. User SSH cần
là tài khoản đang vận hành PM2 và checkout `/srv/apps/LCSP`. Dùng khóa SSH
riêng cho Actions và lưu host key đã xác minh vào `VPS_KNOWN_HOSTS`.
Cho phép hai nhánh `main` và `develop` dùng environment production nếu
repo có cấu hình giới hạn nhánh.

Workflow yêu cầu mặc định **3 GiB (3.072 MiB) trống** trên từng filesystem dùng
để build. Có thể chỉnh qua biến environment `PM2_MIN_FREE_MIB`. Chạy
`disk-only` để xem dung lượng trước lần deploy đầu tiên. Khi deploy,
checkout phải sạch và `origin` phải đọc được nhánh đã chọn. Workflow kiểm
tra SHA đúng với đầu nhánh trước khi drain Agent Runtime. Theo dõi kết quả
của API, Web và Agent Runtime trong log Actions.

`disk-only` báo trạng thái thiếu dung lượng trong log và vẫn hoàn tất báo cáo.
Đọc số liệu `docker system df` và dung lượng thư mục riêng biệt vì lớp Docker
có thể dùng chung. Báo cáo đo containerd tại đường dẫn mặc định nếu có và chỉ
hiển thị ID rút gọn, trạng thái Docker và tuổi của sandbox có nhãn LCSP.
Nhóm từ 24 giờ trở lên dùng để ưu tiên điều tra. Cần đối chiếu assessment và
checkpoint trước khi quyết định dọn sandbox.

Chọn `prune-images` trong **Run workflow** để gỡ tag rollback cũ, gỡ các
tham chiếu image LCSP GHCR không trùng image production, dọn dangling image
và build cache không dùng. Chế độ này dùng chung khóa với deploy; không dùng
force khi xóa image, không xóa container hoặc volume. Nếu không xác định được
image production thì dừng dọn image. Log ghi số liệu filesystem trước và sau.

## Image sandbox

Khi deploy bằng Actions, job build phát hành image `linux/amd64` vào GHCR
theo SHA của commit. Job deploy dùng quyền đọc package để VPS pull theo
digest và đối chiếu nhãn revision trước khi drain. Sau lần đầu nếu GHCR từ
chối quyền, kiểm tra package `lcsp-pm2-sandbox` có cấp quyền Actions cho repo.

PM2 dùng tag cục bộ `lcsp-agent-runtime:production-sandbox`. Khi chuyển release,
tag này trỏ tới image theo digest đã kiểm tra để sandbox cũ tiếp tục được nhận
diện theo tên hiện có. LCSP không còn tạo tag rollback
`production-sandbox-last-good` hay `production-sandbox-previous`.
Sau khi API, Web và Agent Runtime đạt kiểm tra và lưu PM2, CI chạy cùng cơ chế
`prune-images` để gỡ cả hai tag cũ và các tham chiếu GHCR sandbox lỗi thời.
Muốn quay lui cần pull lại digest còn tồn tại trên GHCR và đối chiếu schema
sau migration. Docker không bị ép xóa image còn được container sử dụng.

CI cũng dọn image dangling và build cache không sử dụng.
Docker bảo vệ image có tag và image đang được container tham chiếu. Log ghi
dung lượng Docker thu hồi. Nếu dọn lỗi, workflow ghi cảnh báo riêng cho lần
deploy đã vượt qua các bước kiểm tra dịch vụ.

## Bật chế độ reset

Cài lệnh thực thi `/usr/local/sbin/lcsp-reset-data` thuộc tài khoản vận
hành PM2, với quyền `0750`. Workflow truyền hai tham số là đường dẫn
checkout và SHA đang triển khai. Lệnh được gọi sau khi drain Agent Runtime,
build xong và dừng ba tiến trình LCSP. Khi lệnh trả thành công, workflow
kiểm tra lại quyền DB, chạy migrations và khởi động dịch vụ.

Lệnh reset cần sao lưu hoặc chuyển sang bộ lưu trữ trống cho đúng phạm vi
LCSP. Xác định riêng database ứng dụng, database checkpoint LangGraph,
RabbitMQ vhost và các thư mục lưu trữ được cấu hình. Tránh tác động tới
broker, volume hoặc thư mục của ứng dụng khác trên cùng VPS. Nếu reset lỗi,
các tiến trình LCSP vẫn dừng để người vận hành kiểm tra trạng thái dữ liệu
và khôi phục trước khi cho chạy lại.
