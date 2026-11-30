# LCSP-426 Assessment Figma SaaS Light Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring every in-scope Assessment screen, state and prototype flow in production (`apps/web`) to Figma "08 Final SaaS UI — Light" parity, tracked by a machine-validated bidirectional coverage matrix, with no unexplained gaps.

**Architecture:** A coverage matrix (`docs/implementation/lcsp-426/coverage-matrix.json`) is the single source of truth. It is seeded from `figma-inventory.tsv` (171 Figma nodes from the Jira description) and validated by `scripts/check-lcsp-426-coverage.mjs`. Work is delivered in phases P0–P8; each phase takes the matrix rows tagged with that phase, captures before/after evidence, extends existing shared Atomic Design components (never page-specific copies), and moves rows to `VERIFIED` or `DISPOSITIONED`. The validator's `--final` mode is the Definition-of-Done gate for the PR.

**Tech Stack:** Next.js (apps/web), Tailwind CSS v4.3, shadcn/ui, react-hook-form + zod, TanStack Query, `@lcsp/i18n`, `@lcsp/contracts`, `node:test` + `tsx`, Playwright (`playwright.config.ts`, baseURL `http://127.0.0.1:3100`, fixture API on `:3102`), Figma MCP (`claude.ai Figma`).

**Spec:** Jira LCSP-426 description (pasted in the session of 2026-11-29; nodes captured in `docs/implementation/lcsp-426/figma-inventory.tsv`). Figma file key `eQOlQ9FcIGOOjlCqDZEQWd`.

## Global Constraints

- Tailwind v4.3: use canonical utilities (`min-h-dvh`, `min-h-72`, `rounded-sm`), never arbitrary `-[...]` forms where a built-in exists; before finishing any frontend task, run `rg -- '-\[' <changed tsx>` and replace every built-in-equivalent.
- Atomic Design: shadcn primitives in `apps/web/src/components/ui`; domain-neutral reusable parts in `apps/web/src/components/{atoms,molecules,organisms}`; feature composition in `apps/web/src/features/<feature>/components/{molecules,organisms}`. Schemas/types/config live in sibling `schemas/`, `types/`, `config/` dirs.
- All customer-facing copy (labels, helper text, validation, alerts, aria-labels, metadata) is a key resolved from `@lcsp/i18n`; no hardcoded display strings in `apps/web`.
- Brand: reuse the production `LCSPLogo` (Logo Lockup for nav/auth/admin/footer); never recreate or substitute text/Lucide.
- Forms: `react-hook-form` + `zod`; schemas in feature `schemas/`; field molecules bind through `FormProvider`/`useFormContext`.
- Value sets: no TS `enum` and no string-literal unions; use `as const` objects + derived types; domain/API values `SCREAMING_SNAKE_CASE` from `packages/contracts`. Before finishing a TS change run: `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'`.
- Business-logic functions added/changed need the five-heading JSDoc (Business purpose / Business rules / Execution flow / Failure cases / Side effects); run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs`. Never regenerate the baseline.
- API envelope `{ ok, data }` / `{ ok:false, problem }`; client calls via shared `apiRequest`; BFF code under `apps/web/src/lib/server`; `LCSP_API_BASE_URL` read in one helper.
- Mock payloads only under `apps/web/src/public/assets/mocks`.
- No unrelated backend changes. No dark/archived designs, no evidence graph. No fabricated results or evidence. Do not expose internal engineering rule/prompt/agent debug.
- Shell: project rule says prefix commands with `rtk`; if `rtk` is not on PATH (it is not on this machine as of 2026-11-29) run the raw command.
- Required viewports for visual acceptance: 1440×900, 1280×800, 768×1024, 390×844.
- Gate commands per phase: `pnpm run typecheck`, `pnpm run test:web`, `pnpm run check:imports`, `pnpm run check:contracts`, `pnpm run check:business-logic-docs`, `pnpm run test:business-logic-docs`, `node scripts/check-lcsp-426-coverage.mjs`.
- After code changes run `graphify update .` only if `graphify-out/` exists (it does not as of 2026-11-29).

---

## Scope decision (2026-11-29, user)

After Phase 1, deliver ONLY Phase 6 (selected-rule audit and streaming, matrix rows with `phase: "P6"`) and Phase 7 (findings, evidence, reports, export, rows with `phase: "P7"`). Phases P2 (workspace), P3 (list/create/actions), P4 (repository setup) and P5 (discovery/requests) are OUT of scope for this delivery; their matrix rows stay `BASELINED` and must be covered by a follow-up ticket before the Jira item can be closed. Consequences: (1) the final gate runs per phase (`node scripts/check-lcsp-426-coverage.mjs --final --phase P1`, `--phase P6`, `--phase P7`), not over the whole matrix; (2) Phase 8 (cross-cutting checks + PR package) is limited to P1, P6 and P7 screens and the PR must list P2–P5 rows as explicit gaps; (3) rows owned by P3 (R151–R154 narrow-width table behavior) remain `IN_PROGRESS` with that reason.


**Update (2026-11-29, user):** Phase 7 is also dropped. Delivery is Phase 1 (only the parts Phase 6 needs: tokens, shell, row/table, state/tone components) plus Phase 6. Phases P2, P3, P4, P5, P7 and the unfinished Phase 1 rows (R018, R155-R157, R158-R162/R165/R171 isolated-capture-only) are explicit gaps for follow-up tickets. Final gates: `--final --phase P1` and `--phase P6` only.

## Deviations from the Jira description (decisions to confirm at kickoff)

1. **Phased, stacked delivery instead of one big-bang PR.** 171 nodes / 13 SP cannot be reviewed as one diff. Each phase is its own commit series on the current branch `fix/LCSP-426-...`; one PR is still opened at the end containing the final matrix, but reviewers can review phase-by-phase. Rationale: the description demands per-state evidence and reviewer-approved dispositions, which are only reviewable in slices.
2. **Matrix is JSON + validator, not a spreadsheet/Confluence table.** Machine-checkable "no unclassified destination" and bidirectional route coverage; rendered to Markdown for the PR body.
3. **"Distinct state" screenshot rule.** Repeated example variants (Findings 5 variants, Discovery 5 info-request variants, Selection/Result filters, Streaming/Paused previews) share one component; each gets one matrix row but screenshots are required per distinct *state*, not per data example. Variants that differ only by data are recorded as `DUPLICATE` of the representative row with evidence that they render through the same component.
4. **Prototype traversal is done via Figma MCP reactions** (`get_metadata`/`get_design_context` on entry frames), not by hand-clicking Present mode; unresolved destinations become new rows (Task 0.3).
5. **Product/design sign-off cannot be produced by this work.** Rows needing it carry `disposition.approvedBy = "PENDING_REVIEW"`; `--final` fails until a human replaces it. This is intentional.
6. **Wireframe-only rows (M05–M07, 131, 135) default to `DISPOSITIONED` / `DESIGN_GAP`** unless current contract verification (Task 0.5) proves backend support, in which case they are adapted to Light.

---

## File Structure

Create:
- `docs/implementation/lcsp-426/figma-inventory.tsv` — DONE (seed data).
- `docs/implementation/lcsp-426/README.md` — matrix field definitions + status model (Task 0.1).
- `docs/implementation/lcsp-426/coverage-matrix.json` — the matrix (generated by Task 0.2, edited by every phase).
- `docs/implementation/lcsp-426/baseline-routes.md` — route/component inventory (Task 0.4).
- `docs/implementation/lcsp-426/contract-verification.md` — backend capability check (Task 0.5).
- `docs/implementation/lcsp-426/evidence/<rowId>/{figma,before,after}-<viewport>.png` — evidence.
- `scripts/lib/lcsp-426-matrix.mjs` — constants + `validateMatrix()` (pure, testable).
- `scripts/check-lcsp-426-coverage.mjs` — CLI (`--final`, `--phase P3`, `--render-md`).
- `scripts/check-lcsp-426-coverage.test.mjs` — `node:test` for the validator.
- `scripts/seed-lcsp-426-matrix.mjs` — TSV → matrix rows (idempotent).
- `tests/e2e/lcsp-426/capture.spec.ts` + `tests/e2e/lcsp-426/capture-routes.ts` — evidence capture harness.

Modify per phase (existing shared components first; see each phase).

---

## Matrix field definitions (Task 0.1 writes these into README.md)

Each row of `rows[]`:

| Field | Type | Rule |
|---|---|---|
| `id` | `R###` | unique, assigned by seed in TSV order |
| `figma.nodeId` | `1662-658` form | unique per row; URL derived: `https://www.figma.com/design/eQOlQ9FcIGOOjlCqDZEQWd/LCSP-Wireframes?node-id=<nodeId>` |
| `figma.label` | string | from TSV |
| `section` | `AUTHORITY \| WORKSPACE \| ENTRY \| DISCOVERY \| AUDIT \| FINDINGS \| ACTIONS \| POST_MIGRATION \| WIREFRAME_GAP \| DS \| DISCOVERED` | `DISCOVERED` = found during prototype traversal, not in Jira |
| `classification` | `FINAL_LIGHT \| BEHAVIOR_REFERENCE \| WIREFRAME_ONLY \| REFERENCE_ONLY \| COMPONENT_SPEC \| CONDITIONAL_ADMIN \| OBSOLETE` | drives which checks apply |
| `phase` | `P0..P8` | owning delivery phase |
| `transitions[]` | `{ trigger, destinationId \| null, destinationNodeId \| null, note }` | every prototype reaction; `destinationId` must resolve to a row id; unresolved Figma destinations must first be added as `DISCOVERED` rows |
| `route` | string \| null | Next route pattern, e.g. `/assessments/[id]` (+ `?query` or overlay name) |
| `components[]` | string[] | repo-relative component paths that render the frame |
| `backend` | `{ state, permission }` | real backend state/permission (contract constant names) or `{ state: "NONE", permission: "NONE" }` for pure design-system rows |
| `expectedBehavior` | string | one sentence, observable |
| `tests[]` | string[] | repo-relative test file paths (unit and/or Playwright) |
| `viewports[]` | numbers | widths verified: subset of `[1440,1280,768,390]` |
| `evidence` | `{ figma, before[], after[] }` | repo-relative PNG paths |
| `status` | `NOT_STARTED \| BASELINED \| IN_PROGRESS \| IMPLEMENTED \| VERIFIED \| DISPOSITIONED` | see rules below |
| `disposition` | `null \| { kind, reason, evidence, approvedBy, followUp }` | `kind` ∈ `DUPLICATE \| UNSUPPORTED \| OBSOLETE \| DESIGN_GAP`; `followUp` (Jira key) required for `UNSUPPORTED`/`DESIGN_GAP`; `duplicateOf` row id required for `DUPLICATE` |

Validator rules (Task 0.2 implements exactly these):
- R1 ids unique, nodeIds unique.
- R2 every `transitions[].destinationId` resolves to an existing row.
- R3 `VERIFIED` requires non-empty `tests`, `evidence.after`, `evidence.figma`, `viewports` ⊇ `[1440,1280,768,390]` (for `COMPONENT_SPEC`: ⊇ `[1440,390]`), and (`route` or `components` non-empty).
- R4 `DISPOSITIONED` requires a complete `disposition`; `DUPLICATE` requires `duplicateOf` resolving to a different row; `UNSUPPORTED`/`DESIGN_GAP` require `followUp` matching `/^LCSP-\d+$/`.
- R5 `--final`: no row may be `NOT_STARTED`/`BASELINED`/`IN_PROGRESS`/`IMPLEMENTED`; no `approvedBy === "PENDING_REVIEW"`.
- R6 bidirectional: every discovered app route (from `apps/web/src/app/**/page.tsx` containing `assessments`) must be claimed by ≥1 row's `route` (prefix match).
- R7 `evidence.*` paths must exist on disk (checked by CLI only, not by the pure function).

---

## Phase map

| Phase | Scope (matrix `phase`) | Rows (approx.) |
|---|---|---|
| P0 | Foundations: matrix, validator, inventory, traversal, baseline, harness, contract check | AUTHORITY + tooling |
| P1 | Light foundation, shell, header, tabs, shared row/table/input/button/popover components, state matrix, customer nav, quick actions | DS + 2 WORKSPACE |
| P2 | Assessment workspace: Overview, Detail/Main, Question open, Provenance, Compliance preview, Expanded preview, Activity, search/filter | WORKSPACE |
| P3 | List, Create, rename/delete flows, actions menus, post-migration P01 | ENTRY 18/19 + ACTIONS |
| P4 | Repository setup (GitHub + GitLab), connection, source overview, overlays, errors/PAT | ENTRY rest |
| P5 | Discovery / interview / information requests, answer types A01–A05 | DISCOVERY |
| P6 | Selected-rule audit, streaming, pause/resume, runtime states R01–R09, P04*/P06 | AUDIT |
| P7 | Findings, legal evidence, report, export, reports entry | FINDINGS |
| P8 | Cross-cutting verification (responsive, a11y, reload, deep links, duplicate submit), PR package | all |

Phase gate (every phase P1–P7): all rows of the phase are `VERIFIED` or `DISPOSITIONED`, `node scripts/check-lcsp-426-coverage.mjs --phase Pn` exits 0, and all Global-Constraint gate commands pass.

---

# Phase 0 — Foundations

### Task 0.1: Matrix README and constants module

**Files:**
- Create: `scripts/lib/lcsp-426-matrix.mjs`
- Create: `docs/implementation/lcsp-426/README.md`
- Test: `scripts/check-lcsp-426-coverage.test.mjs`

**Interfaces:**
- Produces (from `scripts/lib/lcsp-426-matrix.mjs`):
  `STATUSES`, `CLASSIFICATIONS`, `DISPOSITION_KINDS`, `REQUIRED_VIEWPORTS = [1440,1280,768,390]`, `COMPONENT_VIEWPORTS = [1440,390]`,
  `validateMatrix(matrix, { final = false, phase = null, routes = null }) => string[]` (array of human-readable errors; empty = valid).

- [ ] **Step 1: Write the failing tests**

```js
// scripts/check-lcsp-426-coverage.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { validateMatrix } from "./lib/lcsp-426-matrix.mjs";

const base = (over = {}) => ({
  id: "R001",
  figma: { nodeId: "1662-826", label: "20 Detail / Main" },
  section: "WORKSPACE",
  classification: "FINAL_LIGHT",
  phase: "P2",
  transitions: [],
  route: null,
  components: [],
  backend: { state: "NONE", permission: "NONE" },
  expectedBehavior: "Renders the assessment detail.",
  tests: [],
  viewports: [],
  evidence: { figma: [], before: [], after: [] },
  status: "NOT_STARTED",
  disposition: null,
  ...over,
});
const m = (...rows) => ({ rows });

test("valid minimal matrix passes in non-final mode", () => {
  assert.deepEqual(validateMatrix(m(base())), []);
});

test("duplicate ids and nodeIds are rejected", () => {
  const errs = validateMatrix(m(base(), base()));
  assert.ok(errs.some((e) => e.includes("duplicate id R001")));
  assert.ok(errs.some((e) => e.includes("duplicate nodeId 1662-826")));
});

test("unresolved transition destination is rejected", () => {
  const row = base({ transitions: [{ trigger: "click", destinationId: "R999", destinationNodeId: null, note: "" }] });
  assert.ok(validateMatrix(m(row)).some((e) => e.includes("R001") && e.includes("R999")));
});

test("VERIFIED requires tests, evidence and all viewports", () => {
  const errs = validateMatrix(m(base({ status: "VERIFIED", route: "/assessments/[id]" })));
  assert.ok(errs.some((e) => e.includes("tests")));
  assert.ok(errs.some((e) => e.includes("evidence.after")));
  assert.ok(errs.some((e) => e.includes("viewports")));
});

test("VERIFIED row with full proof passes", () => {
  const row = base({
    status: "VERIFIED",
    route: "/assessments/[id]",
    tests: ["apps/web/tests/x.test.ts"],
    viewports: [1440, 1280, 768, 390],
    evidence: { figma: ["a.png"], before: ["b.png"], after: ["c.png"] },
  });
  assert.deepEqual(validateMatrix(m(row)), []);
});

test("COMPONENT_SPEC only needs 1440 and 390", () => {
  const row = base({
    classification: "COMPONENT_SPEC",
    status: "VERIFIED",
    components: ["apps/web/src/components/ui/button.tsx"],
    tests: ["apps/web/tests/design-system-primitives-ui.test.tsx"],
    viewports: [1440, 390],
    evidence: { figma: ["a.png"], before: [], after: ["c.png"] },
  });
  assert.deepEqual(validateMatrix(m(row)), []);
});

test("DISPOSITIONED needs a complete disposition", () => {
  const bad = base({ status: "DISPOSITIONED", disposition: { kind: "DESIGN_GAP", reason: "x", evidence: "y", approvedBy: "PENDING_REVIEW" } });
  assert.ok(validateMatrix(m(bad)).some((e) => e.includes("followUp")));
  const dup = base({ status: "DISPOSITIONED", disposition: { kind: "DUPLICATE", reason: "x", evidence: "y", approvedBy: "PENDING_REVIEW" } });
  assert.ok(validateMatrix(m(dup)).some((e) => e.includes("duplicateOf")));
});

test("final mode rejects unfinished rows and PENDING_REVIEW", () => {
  assert.ok(validateMatrix(m(base()), { final: true }).some((e) => e.includes("NOT_STARTED")));
  const pending = base({ status: "DISPOSITIONED", disposition: { kind: "OBSOLETE", reason: "dark", evidence: "e.png", approvedBy: "PENDING_REVIEW" } });
  assert.ok(validateMatrix(m(pending), { final: true }).some((e) => e.includes("PENDING_REVIEW")));
});

test("phase filter limits checks to that phase", () => {
  const rows = m(base({ phase: "P2" }), base({ id: "R002", figma: { nodeId: "1-1", label: "x" }, phase: "P3" }));
  assert.deepEqual(validateMatrix(rows, { final: true, phase: "P9" }), []);
  assert.equal(validateMatrix(rows, { final: true, phase: "P3" }).length, 1);
});

test("unclaimed route is rejected (bidirectional)", () => {
  const errs = validateMatrix(m(base({ route: "/assessments/[id]" })), { routes: ["/assessments/[id]", "/assessments/[id]/report"] });
  assert.ok(errs.some((e) => e.includes("/assessments/[id]/report")));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test scripts/check-lcsp-426-coverage.test.mjs`
Expected: FAIL with `Cannot find module './lib/lcsp-426-matrix.mjs'`.

- [ ] **Step 3: Implement the module**

```js
// scripts/lib/lcsp-426-matrix.mjs
export const STATUSES = Object.freeze({
  NOT_STARTED: "NOT_STARTED", BASELINED: "BASELINED", IN_PROGRESS: "IN_PROGRESS",
  IMPLEMENTED: "IMPLEMENTED", VERIFIED: "VERIFIED", DISPOSITIONED: "DISPOSITIONED",
});
export const CLASSIFICATIONS = Object.freeze({
  FINAL_LIGHT: "FINAL_LIGHT", BEHAVIOR_REFERENCE: "BEHAVIOR_REFERENCE", WIREFRAME_ONLY: "WIREFRAME_ONLY",
  REFERENCE_ONLY: "REFERENCE_ONLY", COMPONENT_SPEC: "COMPONENT_SPEC",
  CONDITIONAL_ADMIN: "CONDITIONAL_ADMIN", OBSOLETE: "OBSOLETE",
});
export const DISPOSITION_KINDS = Object.freeze({
  DUPLICATE: "DUPLICATE", UNSUPPORTED: "UNSUPPORTED", OBSOLETE: "OBSOLETE", DESIGN_GAP: "DESIGN_GAP",
});
export const REQUIRED_VIEWPORTS = [1440, 1280, 768, 390];
export const COMPONENT_VIEWPORTS = [1440, 390];
export const PENDING_REVIEW = "PENDING_REVIEW";
const UNFINISHED = new Set([STATUSES.NOT_STARTED, STATUSES.BASELINED, STATUSES.IN_PROGRESS, STATUSES.IMPLEMENTED]);

/** Validate the LCSP-426 coverage matrix. Returns a list of errors; empty means valid. */
export function validateMatrix(matrix, { final = false, phase = null, routes = null } = {}) {
  const errors = [];
  const rows = matrix.rows ?? [];
  const ids = new Set();
  const nodeIds = new Set();
  for (const r of rows) {
    if (ids.has(r.id)) errors.push(`duplicate id ${r.id}`);
    ids.add(r.id);
    if (nodeIds.has(r.figma.nodeId)) errors.push(`duplicate nodeId ${r.figma.nodeId}`);
    nodeIds.add(r.figma.nodeId);
  }
  for (const r of rows) {
    for (const t of r.transitions ?? []) {
      if (t.destinationId && !ids.has(t.destinationId)) {
        errors.push(`${r.id}: transition destination ${t.destinationId} does not resolve`);
      }
    }
    if (phase && r.phase !== phase) continue;
    if (r.status === STATUSES.VERIFIED) {
      const need = r.classification === CLASSIFICATIONS.COMPONENT_SPEC ? COMPONENT_VIEWPORTS : REQUIRED_VIEWPORTS;
      if (!r.tests?.length) errors.push(`${r.id}: VERIFIED requires tests`);
      if (!r.evidence?.after?.length) errors.push(`${r.id}: VERIFIED requires evidence.after`);
      if (!r.evidence?.figma?.length) errors.push(`${r.id}: VERIFIED requires evidence.figma`);
      if (!need.every((w) => r.viewports?.includes(w))) errors.push(`${r.id}: VERIFIED requires viewports ${need.join(",")}`);
      if (!r.route && !r.components?.length) errors.push(`${r.id}: VERIFIED requires route or components`);
    }
    if (r.status === STATUSES.DISPOSITIONED) {
      const d = r.disposition;
      if (!d || !Object.values(DISPOSITION_KINDS).includes(d.kind) || !d.reason || !d.evidence || !d.approvedBy) {
        errors.push(`${r.id}: DISPOSITIONED requires complete disposition (kind, reason, evidence, approvedBy)`);
      } else {
        if (d.kind === DISPOSITION_KINDS.DUPLICATE && !(d.duplicateOf && d.duplicateOf !== r.id && ids.has(d.duplicateOf))) {
          errors.push(`${r.id}: DUPLICATE requires duplicateOf resolving to another row`);
        }
        if ([DISPOSITION_KINDS.UNSUPPORTED, DISPOSITION_KINDS.DESIGN_GAP].includes(d.kind) && !/^LCSP-\d+$/.test(d.followUp ?? "")) {
          errors.push(`${r.id}: ${d.kind} requires followUp Jira key`);
        }
      }
    }
    if (final) {
      if (UNFINISHED.has(r.status)) errors.push(`${r.id}: status ${r.status} not allowed in final mode`);
      if (r.disposition?.approvedBy === PENDING_REVIEW) errors.push(`${r.id}: disposition approvedBy is PENDING_REVIEW`);
    }
  }
  if (routes) {
    for (const route of routes) {
      if (!rows.some((r) => r.route && (r.route === route || r.route.startsWith(`${route}?`) || r.route.startsWith(`${route}#`)))) {
        errors.push(`route ${route} is not claimed by any matrix row`);
      }
    }
  }
  return errors;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test scripts/check-lcsp-426-coverage.test.mjs`
Expected: PASS (10 tests).

- [ ] **Step 5: Write `docs/implementation/lcsp-426/README.md`**

Copy the "Matrix field definitions" table and the R1–R7 rules from this plan verbatim, plus the status transition order `NOT_STARTED → BASELINED → IN_PROGRESS → IMPLEMENTED → VERIFIED` (or `→ DISPOSITIONED` from any state).

- [ ] **Step 6: Commit**

```bash
git add scripts/lib/lcsp-426-matrix.mjs scripts/check-lcsp-426-coverage.test.mjs docs/implementation/lcsp-426/README.md docs/implementation/lcsp-426/figma-inventory.tsv docs/superpowers/plans/2026-11-29-lcsp-426-assessment-figma-light-parity.md
git commit -m "docs(LCSP-426): add coverage matrix model, validator and inventory"
```

### Task 0.2: Seed script, CLI and generated matrix

**Files:**
- Create: `scripts/seed-lcsp-426-matrix.mjs`, `scripts/check-lcsp-426-coverage.mjs`
- Create (generated): `docs/implementation/lcsp-426/coverage-matrix.json`

**Interfaces:**
- Consumes: `validateMatrix` from Task 0.1; `figma-inventory.tsv` columns `section, phase, classification, nodeId, label`.
- Produces: `coverage-matrix.json` `{ "rows": [...] }` with every TSV row at `status: "NOT_STARTED"`; CLI `node scripts/check-lcsp-426-coverage.mjs [--final] [--phase Pn] [--render-md]`.

- [ ] **Step 1: Write the seed script**

```js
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
```

- [ ] **Step 2: Write the CLI**

```js
// scripts/check-lcsp-426-coverage.mjs
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { validateMatrix } from "./lib/lcsp-426-matrix.mjs";

const root = new URL("../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const args = process.argv.slice(2);
const final = args.includes("--final");
const phase = args.includes("--phase") ? args[args.indexOf("--phase") + 1] : null;
const matrixPath = join(root, "docs/implementation/lcsp-426/coverage-matrix.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8"));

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
```

- [ ] **Step 3: Generate and validate**

Run: `node scripts/seed-lcsp-426-matrix.mjs && node scripts/check-lcsp-426-coverage.mjs`
Expected: first prints `matrix rows: 171`; second exits 1 listing every un-claimed assessments route (expected, closed in Task 0.4). If a row count differs from the TSV line count minus header, stop and fix the seed.

- [ ] **Step 4: Commit**

```bash
git add scripts/seed-lcsp-426-matrix.mjs scripts/check-lcsp-426-coverage.mjs docs/implementation/lcsp-426/coverage-matrix.json
git commit -m "chore(LCSP-426): seed coverage matrix from Figma inventory"
```

### Task 0.3: Prototype traversal — classify every destination

**Files:**
- Modify: `docs/implementation/lcsp-426/coverage-matrix.json` (fills `transitions`, appends `DISCOVERED` rows)

**Interfaces:**
- Consumes: matrix from Task 0.2; Figma MCP.
- Produces: every `FINAL_LIGHT` row with its reactions recorded; zero transitions whose `destinationNodeId` lacks a row.

- [ ] **Step 1: Open a Figma session and load the design-to-code skill**

Invoke skill `figma-design-to-code`, then `mcp__claude_ai_Figma__create_session` with fileKey `eQOlQ9FcIGOOjlCqDZEQWd` and task "LCSP-426 prototype traversal". (Tools are deferred: load via `ToolSearch select:mcp__claude_ai_Figma__create_session,mcp__claude_ai_Figma__get_metadata,mcp__claude_ai_Figma__get_design_context,mcp__claude_ai_Figma__get_screenshot`.)

- [ ] **Step 2: Per entry frame, read reactions**

For each row with `classification` `FINAL_LIGHT` (start with the authority page `1662-658` and the sections' entry frames: 106, 20, 18, 19, 76, 82, 23, 58, 62, 67, 107), call `get_design_context`/`get_metadata` and record every reaction as `{ trigger, destinationNodeId, destinationId, note }`. `destinationId` = row whose `figma.nodeId` equals the destination; if none exists, append a new row with `section: "DISCOVERED"`, `classification` chosen by the rule: Light frame → `FINAL_LIGHT`; dark/archived/evidence-graph → `OBSOLETE` (+ DISPOSITIONED row with `evidence` = screenshot of the obsolete frame); admin/billing/settings out of scope → `OBSOLETE` with reason `OUT_OF_SCOPE_MODULE`. Repeat on newly discovered rows until none remain (queue-until-empty).

- [ ] **Step 3: Validate**

Run: `node scripts/check-lcsp-426-coverage.mjs`
Expected: no `transition destination ... does not resolve` errors. Add to `README.md` a "Traversal log" section listing frames visited and discovered rows count.

- [ ] **Step 4: Commit**

```bash
git add docs/implementation/lcsp-426
git commit -m "docs(LCSP-426): classify all prototype destinations in coverage matrix"
```

### Task 0.4: Baseline inventory of routes and components

**Files:**
- Create: `docs/implementation/lcsp-426/baseline-routes.md`
- Modify: `coverage-matrix.json` (`route`, `components`, `backend`, `expectedBehavior`, status `BASELINED`)

**Interfaces:**
- Consumes: routes `apps/web/src/app/(workspace)/assessments/{page,new/page,[id]/page,[id]/provenance/page,[id]/report/page}.tsx`; features `assessment-flow`, `assessment-runtime`, `workspace` (components listed under `features/*/components/{molecules,organisms}`); shared components under `apps/web/src/components/**`.
- Produces: every non-`OBSOLETE` row has `route` or `components` filled; `baseline-routes.md` maps route → organism → molecules → BFF route under `apps/web/src/app/api`.

- [ ] **Step 1: Build the inventory**

Run `Read` on each of the five page files, then trace each to its organism (`assessment-workspace-layout.tsx`, `assessment-chat-view.tsx`, `assessment-report-view.tsx`, `assessment-provenance-view.tsx`, `create-assessment-form.tsx`, `repository-setup-*.tsx`, `workspace-overview.tsx`, `app-shell.tsx`, `assessment-app-shell.tsx`). Write the table into `baseline-routes.md`: `route | page file | organism | key molecules | BFF routes | backend state source`.

- [ ] **Step 2: Map rows**

For each row, set `route` (Next pattern + `?overlay=<name>` for dialogs/popovers/drawers), `components[]`, `backend.state`/`permission` from `packages/contracts` constant names (grep `packages/contracts/src` for the constant; never raw strings), `expectedBehavior`, status `BASELINED`. Rows with no current implementation: leave `components: []` and set `expectedBehavior` and `status: BASELINED` — they become implementation work in their phase.

- [ ] **Step 3: Validate**

Run: `node scripts/check-lcsp-426-coverage.mjs`
Expected: PASS — all assessments routes are claimed (R6).

- [ ] **Step 4: Commit**

```bash
git add docs/implementation/lcsp-426
git commit -m "docs(LCSP-426): baseline route and component inventory"
```

### Task 0.5: Backend contract verification for wireframe-only and prototype-only items

**Files:**
- Create: `docs/implementation/lcsp-426/contract-verification.md`
- Modify: `coverage-matrix.json` (dispositions for `WIREFRAME_ONLY`, `CONDITIONAL_ADMIN`, prototype-only providers)

- [ ] **Step 1: Verify each candidate against code**

For each of: M05 Setup, M06, M07 Audit, M07 Pause/Resume, 131 Partial JSON Export, 135 Pending Context Proposal, 84 Source version selection, GitLab rows 98–103, Export formats (Audit trail / PDF / CSV), grep `packages/contracts/src` and `apps/api/src` (e.g. `rg -i "gitlab|partial.*export|context.*proposal|source.?version" packages/contracts/src apps/api/src`) and existing tests (`apps/web/tests/assessment-report-pdf-binary.test.ts`, `assessment-session-bff-download.test.ts`). Record in the doc: capability, evidence (file:line), verdict `SUPPORTED | PARTIAL | UNSUPPORTED`.

- [ ] **Step 2: Update matrix**

`SUPPORTED` → keep as implementable row in its phase. `UNSUPPORTED`/`PARTIAL` → `DISPOSITIONED` `DESIGN_GAP` or `UNSUPPORTED` with `approvedBy: "PENDING_REVIEW"` and a follow-up key. **Do not invent a Jira key:** if no follow-up exists, ask the user for the key (or to create one) before setting it; until then leave `status: IN_PROGRESS`.

- [ ] **Step 3: Validate and commit**

Run: `node scripts/check-lcsp-426-coverage.mjs`
Expected: PASS.

```bash
git add docs/implementation/lcsp-426
git commit -m "docs(LCSP-426): verify backend contracts for wireframe-only items"
```

### Task 0.6: Evidence capture harness

**Files:**
- Create: `tests/e2e/lcsp-426/capture-routes.ts`, `tests/e2e/lcsp-426/capture.spec.ts`

**Interfaces:**
- Produces: `CAPTURES: Record<rowId, { setup(page): Promise<void>; path: string }>` and a Playwright test that, for each `rowId` in `CAPTURE_ROWS` env (comma list) and each width in `[1440,1280,768,390]`, writes `docs/implementation/lcsp-426/evidence/<rowId>/<kind>-<width>.png` where `kind` = `process.env.CAPTURE_KIND` (`before|after`).

- [ ] **Step 1: Write the harness**

```ts
// tests/e2e/lcsp-426/capture-routes.ts
import type { Page } from "@playwright/test";

export interface CaptureSpec {
  path: string;
  setup?: (page: Page) => Promise<void>;
}
// Filled per phase: one entry per matrix row that renders in the app.
export const CAPTURES: Record<string, CaptureSpec> = {};
```

```ts
// tests/e2e/lcsp-426/capture.spec.ts
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { CAPTURES } from "./capture-routes";

const WIDTHS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
];
const kind = process.env.CAPTURE_KIND ?? "after";
const rows = (process.env.CAPTURE_ROWS ?? "").split(",").filter(Boolean);

for (const rowId of rows) {
  for (const vp of WIDTHS) {
    test(`capture ${rowId} ${kind} @${vp.width}`, async ({ page, baseURL }) => {
      const spec = CAPTURES[rowId];
      expect(spec, `no capture spec for ${rowId}`).toBeTruthy();
      await page.setViewportSize(vp);
      await page.context().addCookies([
        { name: "lcsp_session", value: "billing-e2e-customer", url: baseURL!, httpOnly: true, sameSite: "Lax" },
      ]);
      await spec.setup?.(page);
      await page.goto(spec.path);
      await page.waitForLoadState("networkidle");
      const dir = `docs/implementation/lcsp-426/evidence/${rowId}`;
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: `${dir}/${kind}-${vp.width}.png`, fullPage: true });
      // No horizontal overflow at any viewport.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "horizontal overflow").toBeLessThanOrEqual(0);
    });
  }
}
```

- [ ] **Step 2: Smoke-check with one row**

Add one `CAPTURES` entry for the Assessments list (reuse the cookie/route-mock pattern in `tests/e2e/selected-rule-audit.spec.ts:21-60`, mocks from `apps/web/src/public/assets/mocks`). Run:
`CAPTURE_KIND=before CAPTURE_ROWS=<list row id> pnpm exec playwright test tests/e2e/lcsp-426/capture.spec.ts`
Expected: 4 PNGs written, 4 tests pass (or an overflow failure that is itself recorded as a baseline defect for P3).

- [ ] **Step 3: Commit**

```bash
git add tests/e2e/lcsp-426
git commit -m "test(LCSP-426): add multi-viewport evidence capture harness"
```

**Phase 0 gate:** matrix exists, all destinations classified, `node scripts/check-lcsp-426-coverage.mjs` exits 0, baseline + contract docs committed. Report row counts by classification to the user before starting P1.

---

# Phases P1–P7 — Delivery loop

Each phase's concrete task list is **generated from the matrix**, because the exact Figma deltas are only known after Task 0.4 (baseline) and Task 0.6 (screenshots). This is the one place the plan is data-driven rather than enumerated; the loop below is exact and every iteration is bite-sized. Clusters name the shared components that must be extended (verified to exist on 2026-11-29).

### Loop: Task Pn.k — one cluster of rows (≤ ~8 rows sharing a component)

**Files:** the cluster's `components[]` (extend, never fork) + the test file(s) named in the rows.

- [ ] **Step 1: Pull design truth.** For each row: `get_design_context` + `get_screenshot` (Figma MCP, session from Task 0.3). Save to `evidence/<rowId>/figma-<width>.png`; extract tokens with `get_variable_defs` once per phase. Record token → Tailwind/semantic token mapping in the row's `expectedBehavior` only if it deviates from existing tokens in `apps/web/src/app/globals.css`.
- [ ] **Step 2: Capture "before".** Add `CAPTURES[rowId]`, run capture with `CAPTURE_KIND=before`. Set rows `IN_PROGRESS`.
- [ ] **Step 3: Write failing tests.** Component/behavior tests as `apps/web/tests/<name>.test.tsx` (pattern: `assessment-list-and-dialogs.test.tsx`, `assessment-conversation-ui.test.tsx`) covering: variants/states of the row (empty, loading, error, stale, pending/disabled, confirm), keyboard + focus, i18n keys present in both locales, duplicate-submit protection for mutating actions. Where behavior spans routes (deep link, reload persistence, back/close), write a Playwright spec under `tests/e2e/lcsp-426/<phase>.spec.ts`.
  Run: `pnpm --dir apps/web exec node --experimental-test-module-mocks --import tsx --test tests/<name>.test.tsx`. Expected: FAIL for the missing/divergent behavior.
- [ ] **Step 4: Implement minimal change** in the shared component named in the cluster. Copy goes to `@lcsp/i18n` keys (vi + en); schemas/config/types in sibling dirs; any business decision in a UI callback is extracted to a documented function (five headings).
- [ ] **Step 5: Run tests to pass.** Same command. Expected: PASS.
- [ ] **Step 6: Capture "after", compare.** `CAPTURE_KIND=after`; compare each PNG to the Figma PNG at the same width; fix until no visible clipping/overflow/mismatch. Record each real discrepancy you intentionally keep (backend/SRS conflict) as a `disposition` or an `expectedBehavior` note with the decision.
- [ ] **Step 7: Update rows** to `VERIFIED` (fill `components`, `tests`, `viewports`, `evidence`) or `DISPOSITIONED`.
- [ ] **Step 8: Local review gate.** `rg -- '-\[' <changed tsx>`; the enum/literal-union rg from Global Constraints; `pnpm run typecheck`; `pnpm run test:web`; `pnpm run check:imports`; `pnpm run check:contracts`; business-logic checks; `node scripts/check-lcsp-426-coverage.mjs --phase Pn`.
- [ ] **Step 9: Commit** `fix(web): LCSP-426 <cluster> Figma Light parity`.

### Phase clusters (components to extend; rows come from matrix `phase`)

**P1 — Design system & shell.**
- P1.1 Tokens & Light foundation: `apps/web/src/app/globals.css`, `apps/web/src/components/ui/*` (button, input, popover, badge, tabs). Test: `apps/web/tests/design-system-primitives-ui.test.tsx`, `theme-system.test.ts`.
- P1.2 Shell/header/sidebar/tabs (Assessment shell, Tall shell, Header 1220/1380, Assessment tabs, Customer navigation): `features/workspace/components/organisms/{app-shell,app-sidebar,assessment-app-shell,assessment-shell-slots}.tsx`, `molecules/{workspace-header,sidebar-nav-item,sidebar-header-controls}.tsx`. Tests: `assessment-app-shell.test.ts`, `workspace-scroll.spec.ts`. Brand uses `components/atoms/lcsp-logo.tsx` only.
- P1.3 Row/table components (Finding row, Setup status row, Selectable rule row, Assessment table/list row, Report row, Request row): extend `components/molecules/*` and `features/*/components/molecules/{repository-entry-row,rule-audit-option,assessment-summary-card,recent-assessment-item,finding-list}`. Move any reusable-but-feature-local parts into `components/{atoms,molecules}` (domain-neutral).
- P1.4 State matrix (Populated/Sparse/Empty/Filtered/Loading/Error/Stale) + tones: `components/molecules/panel-state.tsx`, `components/atoms/status-badge.tsx`; one panel-state per state, reused everywhere.
- P1.5 Quick actions & popover: `features/workspace/components/molecules/{quick-actions-dialog,recent-filter-popover,recent-filter-submenu}.tsx`.

**P2 — Workspace.** `assessment-workspace-layout.tsx`, `assessment-chat-view.tsx`, `assessment-context-panel.tsx`, `assessment-provenance-view.tsx`, `assessment-outcome-summary.tsx`, `workspace-overview.tsx`, `evidence-inspector.tsx`, `compliance-reasoning-summary.tsx`. Cover Overview, Detail/Main, Question open, Provenance, Compliance preview ↔ Expanded preview, Activity, Main search/outcome filter, Provenance search/filter. Search/filter state must live in the URL (deep link + reload persistence).

**P3 — List/create/actions.** `app/(workspace)/assessments/{page,new/page}.tsx`, `create-assessment-form.tsx` (react-hook-form + zod, schema in `features/workspace/schemas/`), `assessment-actions-menu.tsx`, `rename-assessment-dialog.tsx`, `delete-assessment-dialog.tsx`, `recent-*`. States: rename validation error, updated name, delete menu → confirmation → ready → failed → removed; duplicate-submit guard; focus return on close. Tests: `assessment-list-and-dialogs.test.tsx` (+ new).

**P4 — Repository setup.** `features/assessment-flow/components/**` (provider card → secure connection → URL ready/invalid → connecting → waiting rules → resume → failed/retry → activated; source overview/preview/version). GitHub and GitLab share one component set driven by `git-provider-card`/`git-provider-question` config in `features/assessment-flow/config/`; provider support gated by Task 0.5 verdicts. Tests: `assessment-repository-flow.test.ts`, `readiness-repository-component.test.ts`, `github-repositories-bff.test.ts`, `repository-connections` BFF tests.

**P5 — Discovery / interview / requests.** `assessment-discovery-interview.tsx`, `assessment-discovery-overview.tsx`, `discovery-context-question.tsx`, `structured-answer-control.tsx`, `suggested-answer-decision.tsx`, `discovery-progress.tsx`, `features/workspace` information-requests components (`information-requests-dashboard`, `components/molecules/request-detail.tsx`, `response-form.tsx`). Single/multi/boolean/text, pending/disabled, confirm/reject, all-requests overlay. Tests: `assessment-discovery-interaction.test.tsx`, `discovery-repository-progress.test.tsx`, `information-requests-dashboard.test.tsx`.

**P6 — Selected-rule audit & streaming.** `rule-audit-picker.tsx`, `selectable-rule-list.tsx`, `rule-selection-toolbar.tsx`, `rule-audit-group.tsx`, `audit-progress-panel.tsx`, `streaming-output-message.tsx`, `assessment-runtime-controls.tsx`, `assessment-interaction-bar.tsx`, `legal-rule-output.tsx`, `rule-result-card.tsx`. Preserve genuine streaming, pause/continue, failed/blocked/cancelled/finalizing; one response per applicable raw legal rule; applicability ≠ compliance; no engineering rule/prompt/agent debug. Tests: `assessment-runtime-controls-and-questions.test.tsx`, `assessment-runtime-control-*.test.ts`, `tests/e2e/selected-rule-audit.spec.ts` (extend).

**P7 — Findings/evidence/reports.** `assessment-report-view.tsx`, `finding-list.tsx`, `evidence-inspector.tsx`, `raw-legal-rule-viewer.tsx`, `original-legal-excerpt.tsx`, `assessment-report-actions.tsx`, `report-repository-set.tsx`. Evidence overlays, finding variants (single component), linked legal document, export (PDF/CSV/audit trail/JSON per Task 0.5), reports entry/all-reports overlay. Tests: `assessment-report-link.test.ts`, `assessment-report-pdf-binary.test.ts`, `assessment-provenance-ui.test.tsx`, `tests/assessment-report-v3-*.test.ts`.

---

# Phase 8 — Cross-cutting verification and PR package

### Task 8.1: Responsive, a11y, persistence matrix

**Files:** Create `tests/e2e/lcsp-426/cross-cutting.spec.ts`.

- [ ] **Step 1:** Write Playwright tests (one `test.describe` per route in `baseline-routes.md`) asserting: no horizontal overflow at 1440/1280/768/390; every interactive element reachable by Tab with visible focus; Escape closes every dialog/popover and returns focus to its trigger; reload preserves URL-borne state (filters, tab, selected request); deep link to each route+overlay renders without client navigation; double-click on every mutating button issues exactly one request (count via `page.route`).
- [ ] **Step 2:** Run `pnpm exec playwright test tests/e2e/lcsp-426`. Expected: PASS; failures become rows reopened to `IN_PROGRESS` in their phase.
- [ ] **Step 3:** Commit `test(LCSP-426): cross-cutting responsive, a11y and persistence checks`.

### Task 8.2: Final gate and PR

- [ ] **Step 1:** Run all gates: `pnpm run typecheck && pnpm run test:web && pnpm run check:imports && pnpm run check:contracts && pnpm run check:business-logic-docs && pnpm run test:business-logic-docs && node scripts/check-lcsp-426-coverage.mjs`. Expected: all exit 0.
- [ ] **Step 2:** Run `node scripts/check-lcsp-426-coverage.mjs --final`. Expected: exits 1 **only** for `approvedBy is PENDING_REVIEW` entries — these are the human sign-off items; list them to the user. Any other error is a bug to fix.
- [ ] **Step 3:** Run the `verification-before-completion` skill; then `code-review` skill on the diff.
- [ ] **Step 4:** Render matrix: `node scripts/check-lcsp-426-coverage.mjs --render-md > docs/implementation/lcsp-426/coverage-matrix.md`. Build the PR body (coverage matrix summary, Figma links, before/after evidence paths per distinct state, click-path results from the Playwright reports, reusable-component mapping, tests, explicit gaps + follow-up keys). Ask the user before pushing/opening the PR.

---

## Self-Review

- **Spec coverage:** Req 1 (inventory + bidirectional matrix) → Tasks 0.1–0.5, R6. Req 2 (shell/tokens/shared components/all states) → P1 + loop Step 3. Req 3 (chat/results semantics, streaming, discovery, selection, pause, export) → P5–P7 clusters + constraints. Req 4 (screenshots at 4 viewports, nav tests, keyboard, persistence, deep link, duplicate submit) → Task 0.6 harness, loop Step 3/6, Task 8.1. Req 5 (PR content) → Task 8.2. Acceptance "zero unexplained gaps / sign-off" → validator `--final`, PENDING_REVIEW handling. Wireframe-only + prototype-only providers → Task 0.5.
- **Known limit:** P1–P7 tasks are generated from baseline data (explained above) rather than enumerated; this is deliberate and the loop is exact.
- **Type consistency:** `validateMatrix(matrix, { final, phase, routes })`, `REQUIRED_VIEWPORTS`, `CAPTURES`, `CAPTURE_KIND`, `CAPTURE_ROWS` are used consistently across tasks.
- **Open items needing the user:** (1) confirm the six deviations above, notably phased delivery; (2) Jira follow-up keys for `DESIGN_GAP`/`UNSUPPORTED` dispositions; (3) sign-off owners for `PENDING_REVIEW`.
