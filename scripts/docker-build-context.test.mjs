import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("Docker context exceptions use literal paths so ignored folders can be skipped", async () => {
  // A wildcard exception can make BuildKit descend into excluded local trees,
  // including Windows pytest directories that the Docker sender cannot read.
  const rules = (await readFile(new URL("../.dockerignore", import.meta.url), "utf8"))
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("!"));

  assert.deepEqual(rules.filter((rule) => /[*?\[]/u.test(rule)), []);
  assert.ok(rules.includes("!.env.example"));
  assert.ok(rules.includes("!fogewise-dev-launchers/common/.env.example"));
});
