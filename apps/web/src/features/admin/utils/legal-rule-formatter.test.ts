import assert from "node:assert/strict";
import test from "node:test";
import { formatLegalProvisions } from "./legal-rule-formatter";

test("formatLegalProvisions keeps inline cross-references intact and reflows PDF line wraps", () => {
  const raw = [
    "Điều 1. Phạm vi điều chỉnh",
    "1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:",
    "a) Khoản 4 Điều 8 về cơ chế vận hành, quản lý, khai thác Cổng thông tin điện",
    "tử một cửa về trí tuệ nhân tạo, Cơ sở dữ liệu quốc gia về hệ thống trí tuệ nhân tạo;",
  ].join("\n");

  const formatted = formatLegalProvisions(raw);
  assert.equal(
    formatted,
    [
      "Điều 1. Phạm vi điều chỉnh",
      "1. Nghị định này quy định chi tiết một số điều của Luật Trí tuệ nhân tạo bao gồm:",
      "a) Khoản 4 Điều 8 về cơ chế vận hành, quản lý, khai thác Cổng thông tin điện tử một cửa về trí tuệ nhân tạo, Cơ sở dữ liệu quốc gia về hệ thống trí tuệ nhân tạo;",
    ].join("\n"),
  );
});
