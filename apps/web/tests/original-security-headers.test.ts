import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { originalSecurityHeaders } from "../src/lib/server/original-security-headers.ts";

describe("originalSecurityHeaders", () => {
  it("sandboxes an HTML original, with or without parameters or upper case", () => {
    for (const type of ["text/html", "text/html; charset=utf-8", "TEXT/HTML"]) {
      assert.deepEqual(originalSecurityHeaders(type), { "content-security-policy": "sandbox" });
    }
  });

  it("adds nothing for other types or a missing type", () => {
    for (const type of ["application/pdf", "text/plain", "", null, undefined]) {
      assert.deepEqual(originalSecurityHeaders(type), {});
    }
  });
});
