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

## Traversal log (Task 0.3)

Date: 2026-11-29.

### Method

- Raw extraction used Figma `get_metadata` layer-name parsing only: hidden `Prototype / ... → N` hotspot layers and `Action / ...` instances on each frame.
- `get_design_context` interactions were NOT checked because the `figma-design-to-code` skill was unavailable to the agents. Real Figma reactions (trigger types, destination node ids) are therefore NOT verified. Layer names are designer annotations, not authoritative prototype wiring.
- Raw per-group results (with `*.unresolved.md` notes) live in `traversal/{WORKSPACE,ENTRY,DISCOVERY,AUDIT,FINDINGS,ACTIONS,POST_MIGRATION}.json`; `traversal/UNRESOLVED_SUMMARY.md` lists unresolved in-scope destinations (none).
- A throwaway merge script (not committed) converted raw reactions into compact `transitions[]` per row. No field other than `transitions` was changed on any row.

### Counts

| Group | Rows traversed | Skipped | Raw reactions |
|---|---|---|---|
| WORKSPACE | 13 | 0 | 156 |
| ENTRY | 26 | 1 (R043, REFERENCE_ONLY) | 271 |
| DISCOVERY | 19 | 0 | 300 |
| AUDIT | 19 | 0 | 102 |
| FINDINGS | 16 | 0 | 90 |
| ACTIONS | 15 | 0 | 214 |
| POST_MIGRATION | 28 | 0 | 141 |
| Total | 135 processed (136 entries) | 1 | 1274 |

Compact transitions now in the matrix: 1282 in total across 135 rows (every processed row has at least one).

| Kind | Transitions |
|---|---|
| `IN_SCOPE_ROW` (destinationId resolves) | 169 |
| `OUT_OF_SCOPE_MODULE` (destinationId null) | 351 |
| `DESTINATION_NOT_ENCODED` (destinationId null) | 747 |
| `MANUAL_PROTOTYPE_CHECK_REQUIRED` | 15 |
| `UNRESOLVED_IN_SCOPE` | 0 |

IN_SCOPE edges: 169 (one per distinct trigger layer and target row per row). `DESTINATION_NOT_ENCODED` notes may carry a `candidate: <rowId> (name-based hint, unverified)`; hints are never placed in `destinationId`.

### Childless / manual-check rows

15 rows carry a `MANUAL_PROTOTYPE_CHECK_REQUIRED` transition: R025, R033 (ENTRY); R060, R062, R071-R076 (AUDIT); R126, R131 (POST_MIGRATION); R136, R138, R139 (DISCOVERY section rows). R136 and R138 aggregate several frames, some of which are childless in metadata (frames 71 and 100 in R136; frame 77 and the three AI output preview frames in R138); R139 holds only childless frames. R126 and R131 are component-spec frames with no layers returned for hotspots, so their prototype wiring could not be inspected by layer name either.

### Limitations

- POST_MIGRATION frames carry no `Prototype /` layers, so no destinations are encoded for them; their transitions are `DESTINATION_NOT_ENCODED` or `OUT_OF_SCOPE_MODULE` only.
- Many `Action /` instances (overlay dismiss, filter options, tab strips) do not encode their destination in the layer name; these are recorded as `DESTINATION_NOT_ENCODED` and need a prototype-view or `get_design_context` check.

### Figma rate limit

Parallel `get_metadata` calls from several agents hit the Figma Education plan rate limit. The affected groups were re-run sequentially.

### Frame 15 normalization

Frame 15 is the workspace home. No matrix row is labelled 15, and R006 "106 Overview" is not asserted to be equal to it. Every reaction targeting frame 15 (including the raw R019-R021 entries recorded as `UNRESOLVED_IN_SCOPE`; 12 reactions were re-scoped) is normalized to `OUT_OF_SCOPE_MODULE`. An `UNRESOLVED_IN_SCOPE` reaction without a frame number is treated as unencoded.

### Out-of-scope modules and deviation from the plan

Out-of-scope modules recorded as transitions: workspace home (15), Legal library (25), Artifacts (28), Settings (29), account menu (17) and the locale switcher (plus the unencoded sidebar/workspace-home chrome hotspots).

Deviation from the plan text "every destination becomes a row": these destinations are recorded as transitions with `destinationId: null` (one per distinct module per row, extra triggers summarized as "+k more triggers"), not as rows, because they are outside the assessment module. No `DISCOVERED` rows were added.
