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
