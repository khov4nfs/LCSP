// scripts/check-lcsp-426-coverage.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { validateMatrix } from "./lib/lcsp-426-matrix.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const final = args.includes("--final");
const phase = args.includes("--phase") ? args[args.indexOf("--phase") + 1] : null;
const matrixPath = join(root, "docs/implementation/lcsp-426/coverage-matrix.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8"));

const malformed = (matrix.rows ?? [])
  .map((r, index) => (typeof r?.figma?.nodeId === "string" ? null : `row ${index}: missing figma.nodeId`))
  .filter(Boolean);
if (malformed.length) {
  console.error(malformed.join("\n"));
  process.exit(1);
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name === "page.tsx") out.push(p);
  }
  return out;
}
const appDir = join(root, "apps/web/src/app");
const routes = walk(appDir)
  .map((p) => "/" + relative(appDir, p).replace(/\\/g, "/").replace(/\/?page\.tsx$/, "").split("/").filter((s) => !/^\(.*\)$/.test(s)).join("/"))
  .map((r) => r.replace(/\/$/, "") || "/")
  .filter((r) => r.includes("assessments"));

const errors = validateMatrix(matrix, { final, phase, routes });
for (const r of matrix.rows) {
  for (const p of [...r.evidence.figma, ...r.evidence.before, ...r.evidence.after]) {
    if (!existsSync(join(root, p))) errors.push(`${r.id}: evidence file missing: ${p}`);
  }
}
if (args.includes("--render-md")) {
  console.log("| id | node | label | class | phase | route | status | tests |\n|---|---|---|---|---|---|---|---|");
  for (const r of matrix.rows) console.log(`| ${r.id} | ${r.figma.nodeId} | ${r.figma.label} | ${r.classification} | ${r.phase} | ${r.route ?? ""} | ${r.status} | ${r.tests.length} |`);
}
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }
console.log(`coverage matrix OK (${matrix.rows.length} rows${phase ? `, phase ${phase}` : ""}${final ? ", final" : ""})`);
