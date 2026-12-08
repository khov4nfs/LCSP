import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";

function collectSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      files.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

test("all literal i18n message keys referenced in apps/web/src resolve in en and vi", () => {
  // Why: Missing or mis-cased i18n keys silently fall back to displaying the raw key string in the UI.
  // How: Scan all TS/TSX files under apps/web/src for canonical message key literals and assert resolveMessage returns translated text.
  // Invariant: Every referenced literal key resolves to a non-empty string distinct from the key in both locales.
  const webSrcRoot = path.resolve(process.cwd(), "apps/web/src");
  const keyPattern =
    /["'`]((?:pages|common|auth|assessment)\.[a-zA-Z0-9_.-]+)["'`]/g;
  const unresolved: string[] = [];

  for (const file of collectSourceFiles(webSrcRoot)) {
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      let match: RegExpExecArray | null;
      keyPattern.lastIndex = 0;
      while ((match = keyPattern.exec(line)) !== null) {
        const key = match[1];
        if (key.endsWith(".")) continue;
        for (const locale of ["en", "vi"] as const) {
          const resolved = resolveMessage(locale, key as MessageKey);
          // pages.marketing.footer is intentionally empty when no footer notice is configured.
          const allowEmpty = key === "pages.marketing.footer";
          if (resolved === key || (!allowEmpty && resolved.trim().length === 0)) {
            unresolved.push(`${locale}: ${path.relative(process.cwd(), file)}:${index + 1} -> ${key}`);
          }
        }
      }
    });
  }

  assert.deepEqual(unresolved, []);
});
