# Draft kế thừa rule đã prepare/import từ bản trước (carry-forward)

Trạng thái: **đã triển khai** (chưa commit). Ngày: 2026-12-10. Ticket nền: LCSP-447 (legal effect engine).

## 1. Mục tiêu

Khi admin tạo draft Legal Source mới từ bản ACTIVE, các rule đã prepare hoặc đã import trên bản trước không bị bỏ lại.
Với mỗi rule, hệ thống phải biết điều khoản nó trích dẫn:

- **không đổi** → dùng lại kết quả cũ, không gọi LLM;
- **có đổi / bị sửa đổi / bị bỏ** → rule phải prepare lại;
- draft **thêm điều khoản mới** → chỉ báo cáo.

Rule dù từng do prepare hay do import đều được xử lý như nhau.

## 2. Hiện trạng trước khi làm

| Việc | Hiện trạng |
|---|---|
| Draft kế thừa document/chunk READY của ACTIVE | Đã có (`createNextVersion`), kèm `basedOnVersionId` |
| Import rule và prepare từng rule trên source DRAFT | Đã cho phép (`allowDraftSource`) |
| Chunk của source đã ACTIVE/SUPERSEDED | Bất biến, DB trigger `LEGAL_SOURCE_VERSION_IMMUTABLE` |
| Catalog và kết quả theo draft | **Chưa có.** `legalRuleId` có chứa `sourceVersionId` nên khác nhau giữa hai source; `inputFingerprint` và khóa ủy quyền scope (`selectedScopeKey`) đều gắn với source/catalog/chunk nên không dùng lại được |
| Ghép rule giữa hai catalog | Đã có sẵn trong đường import "portable" (`resolvePortableImport`): ghép theo locator + hash nội dung chuẩn hóa, báo rule không ghép được |

## 3. Thiết kế đã triển khai

### 3.1 Tái dùng đường import, không ghi thẳng vào bảng kết quả

Bản nháp đầu định clone catalog và ghi kết quả trực tiếp. Sau khi đọc code, cách đó bị bỏ vì sẽ phải nhân đôi validate,
ủy quyền scope, tạo run/batch/selection và audit. Thay vào đó:

1. Admin tạo catalog trên draft bằng chức năng sẵn có (`catalogs.create`, sinh rule theo điều khoản).
2. `carry-forward` đọc kết quả mới nhất, thành công của từng rule trên catalog gốc.
3. Phân loại từng rule (mục 3.3).
4. Rule `UNCHANGED` được dựng thành item import "portable" (kèm hash nội dung các điều khoản gốc) rồi đi qua
   `ImportAssessmentRulesCommand` có sẵn. Import tự ghép vào đúng rule của catalog đích, đổi định danh và source ref,
   chạy đủ validate, ủy quyền scope và audit.

Hệ quả có chủ đích: **kết quả mang sang vẫn cần phê duyệt mới cho source mới.** Khóa ủy quyền không dùng lại được.
Admin xác nhận bằng `selfAttestation` (có lý do, được audit) hoặc người duyệt độc lập như mọi import. Carry-forward
không bao giờ tạo phê duyệt thay người.

### 3.2 Dữ liệu (migration `20261210090000_legal_rule_carry_forward`)

- `LegalRuleCatalogVersion.basedOnCatalogVersionId` (FK tự tham chiếu, `Restrict`).
- `PreparationRuleResult.carriedForwardFromId` (FK tự tham chiếu, `Restrict`): result gốc mà revision này sao chép.
- Dữ liệu chỉ ghi thêm; result của bản gốc và rule set ACTIVE không bị sửa.

### 3.3 Phân loại (`domain/carry-forward-classification.ts`, hàm thuần)

So từng điều khoản rule trích dẫn (theo `documentId + locator`) giữa nội dung rule được chuẩn bị trên bản gốc và draft,
bằng fingerprint không phụ thuộc bố cục (`legalTextFingerprints`):

| Loại | Điều kiện | Hành động |
|---|---|---|
| `UNCHANGED` | mọi điều khoản còn, nội dung đã lưu và nội dung đang có hiệu lực (sau sửa đổi đã xác nhận) đều không đổi | được mang sang |
| `AMENDED` | nội dung đã lưu giống nhau nhưng có sửa đổi đã xác nhận làm đổi nội dung hiệu lực | prepare lại |
| `CONTENT_CHANGED` | nội dung đã lưu khác | prepare lại |
| `CITATION_REMOVED` | điều khoản không còn trong draft | prepare lại |

Mức nặng nhất của các điều khoản quyết định loại của rule. Mọi nghi ngờ đều về phía "đã đổi" (không có fingerprint,
rule không trích dẫn gì, điều khoản trùng lặp trong draft). Nội dung hiệu lực lấy từ `resolveEffectiveProvisions` của
LCSP-447 qua `LegalDocumentChunkNode`. Điều khoản mới của draft được báo qua `findNewProvisionKeys` (chỉ báo cáo).

### 3.4 Kết quả báo cáo theo rule

`CARRIED`, `ALREADY_CURRENT` (chạy lại không tạo gì), `NEEDS_PREPARATION`, `NOT_PORTABLE` (kết quả không có assessment
rule), `UNMATCHED` (import không ghép được đúng một rule đích, hoặc nhiều rule gốc cùng trích đúng một điều khoản và
bị đặt sang một bên với lý do `AMBIGUOUS`, vì nếu không import sẽ từ chối cả tài liệu).

### 3.5 Giao diện

Web: route BFF `[catalogId]/carry-forward` (`lib/server/legal-rule-catalog-proxy.ts`), hook `useCarryForwardPreparedRules`,
`LegalRuleCarryForwardDialog` / `LegalRuleCarryForwardPanel` (react-hook-form + zod trong `schemas/`), molecule
`CarryForwardReportSummary`, khóa i18n `pages.legalRuleCatalog.carryForward.*` và thông điệp riêng cho
`LEGAL_RULE_SOURCE_NOT_ACTIVE`.

API:

`POST /admin/legal-rule-catalog/:catalogId/carry-forward` (Admin). `:catalogId` là catalog đích (trên draft). Body:
`baseCatalogVersionId`, `dryRun`, `selfAttestation?`. Đã thêm vào allowlist route.

### 3.6 Guard publish (lỗ hổng đã xác nhận bằng test và đã đóng)

Đường publish rule chọn lọc cho phép source SUPERSEDED, nên catalog của source cũ có thể đè lên rule set ACTIVE được
build từ source mới. Guard mới (`requireSourcePublishable`, dưới activation lock và `FOR SHARE` trên dòng source):

- source ACTIVE → publish như cũ;
- source khác ACTIVE và **không** nêu `expectedActiveRuleSetVersionId` → từ chối 409 `LEGAL_RULE_SOURCE_NOT_ACTIVE`;
- có nêu `expectedActiveRuleSetVersionId` đúng bản đang ACTIVE → vẫn publish được (giữ khả năng rollback).

## 4. Kiểm chứng

- Unit: phân loại (17), item import (6), bộ đọc nguồn (8), ghép portable (11).
- Postgres thật (DB dùng một lần): 6 case carry-forward (dry run; mang rule không đổi, báo rule đổi và điều khoản mới;
  chạy lại không đổi gì; thiếu phê duyệt thì dừng; target không phải draft; rule trích dẫn trùng) và test publish từ
  source SUPERSEDED (đỏ → xanh). Suite unit của các module liên quan và các spec tích hợp liên quan không có hồi quy.
- `tsc`, `check:business-logic-docs`, prettier: sạch.

## 5. Giới hạn đã biết

- Nhánh `AMENDED` ở tầng đọc dữ liệu chỉ có unit test với dữ liệu giả; chưa có test end-to-end dựng quan hệ sửa đổi thật.
- Kết quả không có assessment rule (rule được xác định là không đánh giá được) hiện báo `NOT_PORTABLE`, chưa mang sang
  như một exclusion.
- Draft vẫn đổi được sau khi carry-forward; phải chạy lại. Giữa lúc phân loại và import, thay đổi nội dung điều khoản
  được import bắt lại (ghép theo hash), nhưng một sửa đổi vừa được xác nhận có thể lọt qua khoảng đó.
- Giao diện web đã có (menu "Mang quy tắc sang" của catalog → hộp thoại kiểm tra/mang sang, EN và VI) nhưng **chưa được
  mở thử trong trình duyệt**; mới có test cho schema form, ánh xạ báo cáo, route BFF, thông điệp lỗi và typecheck.
  Menu hiện luôn hiện; nếu catalog không thuộc source nháp thì server từ chối và panel báo lỗi chung.
- Chưa tự động chạy sau mỗi lần import vào draft (quyết định: admin bấm trước).
- Giả định `documentId` được giữ nguyên khi draft copy document: đúng trong test dùng fixture; nếu sai, rule bị coi là
  `CITATION_REMOVED` (an toàn, chỉ tốn một lần prepare).
