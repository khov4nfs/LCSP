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
