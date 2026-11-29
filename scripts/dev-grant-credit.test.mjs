import assert from "node:assert/strict";
import { test } from "node:test";

import { assertLocalDatabase } from "./dev-grant-credit.mjs";

test("dev credit grants are limited to loopback databases", () => {
  assert.doesNotThrow(() =>
    assertLocalDatabase("postgresql://u:p@127.0.0.1:15450/lcsp_dev"),
  );
  assert.throws(
    () => assertLocalDatabase("postgresql://u:p@db.example.com:5432/lcsp_prod"),
    /not a local database/u,
  );
  assert.throws(() => assertLocalDatabase(undefined), /missing or invalid/u);
});
