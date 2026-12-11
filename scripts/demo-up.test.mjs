import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "dotenv";
import { buildDemoEnv } from "./demo-up.mjs";

test("demo env fills every generated secret from the checked-in template", () => {
  const template = readFileSync(
    new URL("../.env.example", import.meta.url),
    "utf8",
  );
  const env = parse(buildDemoEnv(template, { chromaPath: "/tmp/chroma" }));

  assert.equal(new URL(env.DATABASE_URL).pathname, "/lcsp_demo");
  assert.match(env.AI_CONFIGURATION_ENCRYPTION_KEY, /^[0-9a-f]{64}$/u);
  assert.equal(
    Buffer.from(
      JSON.parse(env.GITHUB_CLI_CREDENTIAL_KEK_KEYRING)["kek-v1"],
      "base64",
    ).length,
    32,
  );
  assert.equal(env.LEGAL_CHROMA_PATH, "/tmp/chroma");
});
