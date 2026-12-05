import assert from "node:assert/strict";
import test from "node:test";
import {
  formatLegalCitationLabel,
  formatLegalCitationText,
  reflowSourceText,
} from "./legal-source-text-reflow";

const squash = (text: string) => text.replace(/\s+/gu, "");

test("a sentence wrapped by the PDF is shown as one paragraph", () => {
  const source =
    "3. Trong quá trình thực hiện, nếu phát sinh khó khăn, vướng mắc, đề nghị\ncác cơ quan, tổ chức, cá nhân phản ánh về Bộ Khoa học và Công nghệ để nghiên\ncứu, sửa đổi, bổ sung cho phù hợp./.";
  assert.equal(
    reflowSourceText(source),
    "3. Trong quá trình thực hiện, nếu phát sinh khó khăn, vướng mắc, đề nghị các cơ quan, tổ chức, cá nhân phản ánh về Bộ Khoa học và Công nghệ để nghiên cứu, sửa đổi, bổ sung cho phù hợp./.",
  );
});

test("numbered and lettered items each start their own paragraph", () => {
  const source =
    "1. Đối với người sử dụng\na) Xác định rõ nhu cầu, mục tiêu\nsử dụng và bối cảnh;\nb) Bảo vệ dữ liệu cá nhân,\nbí mật đời tư.";
  assert.deepEqual(reflowSourceText(source).split("\n"), [
    "1. Đối với người sử dụng",
    "a) Xác định rõ nhu cầu, mục tiêu sử dụng và bối cảnh;",
    "b) Bảo vệ dữ liệu cá nhân, bí mật đời tư.",
  ]);
});

test("table cell fragments are joined and lettered sections stay separate", () => {
  const source =
    "Nội dung đánh giá\nMức độ đáp\nứng\n(Đạt/Chưa\nđạt/Chưa áp\ndụng)\nMinh\nchứng\nA. Thông tin chung về hệ\nthống trí tuệ nhân tạo\nB. Nguyên tắc 1: An toàn,\nđộ tin cậy";
  assert.deepEqual(reflowSourceText(source).split("\n"), [
    "Nội dung đánh giá Mức độ đáp ứng (Đạt/Chưa đạt/Chưa áp dụng) Minh chứng",
    "A. Thông tin chung về hệ thống trí tuệ nhân tạo",
    "B. Nguyên tắc 1: An toàn, độ tin cậy",
  ]);
});

test("an upper-case heading stays together and its note starts a new paragraph", () => {
  const source =
    "PHỤ LỤC II\nHƯỚNG DẪN MẪU PHIẾU TỰ ĐÁNH GIÁ TUÂN THỦ KHUNG ĐẠO\nĐỨC TRÍ TUỆ NHÂN TẠO QUỐC GIA\n(Kèm theo Thông tư số 05/2026/TT-BKHCN ngày 10 tháng 3 năm 2026 của\nBộ trưởng Bộ Khoa học và Công nghệ)";
  assert.deepEqual(reflowSourceText(source).split("\n"), [
    "PHỤ LỤC II HƯỚNG DẪN MẪU PHIẾU TỰ ĐÁNH GIÁ TUÂN THỦ KHUNG ĐẠO ĐỨC TRÍ TUỆ NHÂN TẠO QUỐC GIA",
    "(Kèm theo Thông tư số 05/2026/TT-BKHCN ngày 10 tháng 3 năm 2026 của Bộ trưởng Bộ Khoa học và Công nghệ)",
  ]);
});

test("a sentence end followed by a capital letter starts a new paragraph", () => {
  const source =
    "Khoản này áp dụng cho mọi tổ chức.\nTùy theo tính chất của yêu cầu\nthì gia hạn thêm.";
  assert.deepEqual(reflowSourceText(source).split("\n"), [
    "Khoản này áp dụng cho mọi tổ chức.",
    "Tùy theo tính chất của yêu cầu thì gia hạn thêm.",
  ]);
});

test("reflow never changes a single letter of the source wording", () => {
  const source =
    "PHỤ LỤC I\nHƯỚNG DẪN\n1. Đối với người dùng\na) Xác định\nnhu cầu;\nNội dung\nđánh giá\n(nếu có)\n& thời hạn";
  assert.equal(squash(reflowSourceText(source)), squash(source));
});

test("blank input stays blank", () => {
  assert.equal(reflowSourceText(""), "");
  assert.equal(reflowSourceText("  \n \n"), "");
});

test("reflowing already reflowed text changes nothing", () => {
  // Why: the provision heading reflows the stored text and again after stripping a number prefix.
  // How: run the helper twice over a mix of headings, items, table cells and sentences.
  // Invariant: the second pass is a no-op.
  const source =
    "PHỤ LỤC I\nHƯỚNG DẪN\n(Kèm theo Thông tư số 05/2026/TT-BKHCN ngày 10 tháng 3 của\nBộ trưởng)\n1. Đối với người dùng\na) Xác định\nnhu cầu;\nNội dung\nđánh giá\nMinh\nchứng.\nTùy theo tính chất\nthì gia hạn.";
  const once = reflowSourceText(source);
  assert.equal(reflowSourceText(once), once);
});

test("citation formatting joins known glyph gaps and preserves words and structural breaks", () => {
  const source =
    "Điề u 19 của Luật n ày. Dữ liệ u cá n hân.\na) Người đạ i diện d ựa trên quy đ ịnh.\nb) Bên A; dữ liệu riêng tư. Xử l\ný; n\tày.";
  const expected =
    "Điều 19 của Luật này. Dữ liệu cá nhân.\na) Người đại diện dựa trên quy định.\nb) Bên A; dữ liệu riêng tư. Xử l\ný; n\tày.";
  assert.equal(formatLegalCitationText(source), expected);
  assert.equal(formatLegalCitationText(expected), expected);
});

test("keeps the transfer and impact-assessment text readable", () => {
  assert.equal(
    formatLegalCitationText(
      "chuy ển giao d ữ liệu; l ập hồ sơ đánh giá tác đ ộng qua biên gi ới",
    ),
    "chuyển giao dữ liệu; lập hồ sơ đánh giá tác động qua biên giới",
  );
});

test("capitalizes standalone provision labels while preserving sentence citations", () => {
  // A leading label takes a capital, and nested keywords keep their citation roles.
  assert.equal(formatLegalCitationLabel("khoản 3 Điều 60"), "Khoản 3 Điều 60");
  assert.equal(
    formatLegalCitationLabel("điể m b khoản 1 điề u 35"),
    "Điểm b khoản 1 Điều 35",
  );
  assert.equal(formatLegalCitationLabel("điều 21"), "Điều 21");
  assert.equal(formatLegalCitationLabel("chương IV"), "Chương IV");
  assert.equal(formatLegalCitationLabel("PHỤ LỤC II"), "PHỤ LỤC II");
  const title = "Luật sửa đổi, bổ sung một số điều của các luật có liên quan";
  assert.equal(formatLegalCitationLabel(title), title);
  const evidence = "Thay thế cụm từ tại khoản 3 Điều 60.";
  assert.equal(formatLegalCitationText(evidence), evidence);
});

test("joins a detached consonant onset outside the known syllable list", () => {
  assert.equal(
    formatLegalCitationText(
      "Thay th ế cụm từ “an ninh” b ằng cụm từ “an ninh m ạng” tại khoản 2 Điều 33; bỏ ch uyển",
    ),
    "Thay thế cụm từ “an ninh” bằng cụm từ “an ninh mạng” tại khoản 2 Điều 33; bỏ chuyển",
  );
  // A lone point label stays separate from the following word.
  assert.equal(formatLegalCitationText("điểm b ở khoản 2"), "điểm b ở khoản 2");
});
