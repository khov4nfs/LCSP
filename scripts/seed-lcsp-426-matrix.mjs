// scripts/seed-lcsp-426-matrix.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../docs/implementation/lcsp-426/", import.meta.url);
const tsv = readFileSync(new URL("figma-inventory.tsv", dir), "utf8").trim().split("\n").slice(1);
const outUrl = new URL("coverage-matrix.json", dir);
const matrix = existsSync(outUrl) ? JSON.parse(readFileSync(outUrl, "utf8")) : { rows: [] };
const known = new Set(matrix.rows.map((r) => r.figma.nodeId));
let next = matrix.rows.length + 1;
for (const line of tsv) {
  const [section, phase, classification, nodeId, label] = line.split("\t");
  if (known.has(nodeId)) continue;
  matrix.rows.push({
    id: `R${String(next++).padStart(3, "0")}`,
    figma: { nodeId, label },
    section, classification, phase,
    transitions: [], route: null, components: [],
    backend: { state: "NONE", permission: "NONE" },
    expectedBehavior: "", tests: [], viewports: [],
    evidence: { figma: [], before: [], after: [] },
    status: "NOT_STARTED", disposition: null,
  });
}
writeFileSync(outUrl, `${JSON.stringify(matrix, null, 2)}\n`);
console.log(`matrix rows: ${matrix.rows.length}`);
