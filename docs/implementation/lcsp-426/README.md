# LCSP-426 coverage matrix

## Matrix field definitions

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

## Status transitions

Order: `NOT_STARTED → BASELINED → IN_PROGRESS → IMPLEMENTED → VERIFIED` (or `→ DISPOSITIONED` from any state).
