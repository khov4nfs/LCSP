import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import test from "node:test";

const webPackage = JSON.parse(
  readFileSync(new URL("../apps/web/package.json", import.meta.url), "utf8"),
);

test("the web dev entry invokes Next even on early Node 22 releases", () => {
  // A zero exit code is insufficient if the entry silently skips the Next CLI.
  const result = spawnSync(process.execPath, ["dev.mjs", "--help"], {
    cwd: new URL("../apps/web/", import.meta.url),
    encoding: "utf8",
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: next dev/);
});

test("web dev avoids the Turbopack PostCSS worker by default on Windows", async () => {
  // Cover the package entry used by both web-only and full-stack development.
  assert.equal(webPackage.scripts.dev, "node dev.mjs");
  const { nextDevArguments } = await import("../apps/web/dev.mjs");
  const args = ["--hostname", "127.0.0.1", "--port", "3419"];

  assert.deepEqual(nextDevArguments("win32", args), [
    "dev",
    "--webpack",
    ...args,
  ]);
  assert.deepEqual(nextDevArguments("linux", args), ["dev", ...args]);
  assert.deepEqual(nextDevArguments("darwin", args), ["dev", ...args]);
  for (const flag of ["--turbo", "--turbopack", "--webpack"]) {
    assert.deepEqual(nextDevArguments("win32", [flag, ...args]), [
      "dev",
      flag,
      ...args,
    ]);
  }
});
