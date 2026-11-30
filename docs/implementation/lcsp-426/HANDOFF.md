# LCSP-426 handoff (Assessment Figma Light parity)

Written 2026-11-29 so work can resume in a new session. Source of truth for status is `coverage-matrix.json` (per-row `status`, `expectedBehavior`, evidence). Plan: `docs/superpowers/plans/2026-11-29-lcsp-426-assessment-figma-light-parity.md`.

## Scope (user decisions)
- Delivered: Phase 0 (matrix/tooling), the parts of Phase 1 that Phase 6 needs, and Phase 6 (selected-rule audit, streaming, pause/resume, runtime states).
- NOT delivered (explicit gaps, rows stay `BASELINED`): P2 workspace, P3 list/create/rename/delete, P4 repository setup, P5 discovery/requests, P7 findings/evidence/reports/export; Phase 1 leftovers R018, R155-R157 (quick actions, input, button, popover).
- Final gates must run per phase: `node scripts/check-lcsp-426-coverage.mjs --final --phase P1` and `--phase P6` (the whole-matrix `--final` is expected to fail).
- Jira still needs follow-up tickets for every gap above before it can be closed; product/design sign-off cannot be done by Claude.

## Where things are
- Matrix, README (field rules R1–R7, traversal log), baseline routes, contract verification, tokens delta: `docs/implementation/lcsp-426/`.
- Raw Figma prototype traversal (layer-name based, reactions UNVERIFIED): `docs/implementation/lcsp-426/traversal/`.
- Evidence PNG + `*.clip.json` per row: `docs/implementation/lcsp-426/evidence/<rowId>/` (`figma-*`, `before-*`, `after-*`).
- Capture harness: `tests/e2e/lcsp-426/` (`capture.spec.ts`, `capture-routes.ts`, `isolated-capture.spec.ts`).
- Source trace markers: grep `LCSP-426 (` in `apps/web/src` — each marks code whose parity is incomplete or whose Figma frame is prototype-only.

## How to resume
1. `node scripts/check-lcsp-426-coverage.mjs` then list rows that are not done: rows with `status` `IN_PROGRESS`/`BASELINED` in your target phase.
2. Capture: `set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=%LOCALAPPDATA%\ms-playwright\chromium-1243\chrome-win64\chrome.exe` (Playwright wants 1255, 1243 installed), then `CAPTURE_KIND=before|after CAPTURE_ROWS=R060 pnpm exec playwright test tests/e2e/lcsp-426/capture.spec.ts`.
3. Unit tests: `TSX_TSCONFIG_PATH=tsconfig.test.json pnpm --dir apps/web exec node --experimental-test-module-mocks --import tsx --test tests/<file>`. After adding i18n keys run `pnpm --dir packages/i18n build` (dist is gitignored).
4. Commit messages must match `type: LCSP-426 <text>` (repo hook). Stage explicit paths only; never `git stash`/reset while another agent works.
5. Figma MCP: file key `eQOlQ9FcIGOOjlCqDZEQWd`. Call strictly one request at a time (parallel calls hit the Education-plan limit; wait ~60 s and retry). Use `get_design_context` (load the `figma-design-to-code` guidance first) and `get_screenshot`; `get_variable_defs` returns nothing for this file. Real prototype reactions were never verified — only hidden `Prototype / … → N` layer names were read.

## Delivery process used (lean, user-approved)
Per cluster (rows sharing a component): pull Figma → capture before at 1440/1280/768/390 → write behavior-level failing tests (jsdom; not class-string regex) → minimal change to shared components → capture after and compare → update matrix rows (`VERIFIED` only if parity confirmed at all widths and every deviation is in `expectedBehavior`; otherwise `IN_PROGRESS` with the reason) → targeted tests → one commit. Heavy gates (full `pnpm run test:web`, typecheck, `check:imports`, `check:contracts`, `check:business-logic-docs`) once at the end. One review per cluster/phase; one whole-branch review at the end.

## Open items / decisions needed
- R061 Result Detail: missing dark scope summary banner, search/outcome filter, always-open reasoning trace rail, "Open legal source".
- Prototype-only candidates (need reviewer-approved disposition + Jira key): R063, R064–R068, R069–R070, R071–R076 (simulated output conflicts with the no-fabricated-output rule), R138/R139/R140 duplicates. R044, R088, R090 need follow-up Jira keys (see `contract-verification.md`).
- R113 (P06 Complete) needs 4-width captures; R146 is a duplicate candidate of R145; R160 of R159.
- P3-owned narrow-width table behavior (R151–R154) is an open design question.
- Design decisions: Figma uses Inter, app uses Geist; Figma Primary `#087F75` vs `--primary` `#123e46`; `--destructive` vs Figma Non-compliant (see `tokens-delta.md`).
- Marketing/auth/admin components still hardcode the old hex values.
- 15 matrix rows need a manual prototype check (childless frames) — see README "Traversal log".
- PanelState admin visual change (fix wave): the shared card replaced the dashed `ui/empty` and the warning stale banner for every caller; the admin legal-source pages keep full-width skeletons via `loadingLayout=blocks`; default loading description removed and the generic error default no longer claims saved results are unchanged. Recorded in R158/R163/R164/R165.
- i18n violation (pre-existing, needs a ticket): `assessment-context-panel.tsx:371,379` hardcodes Vietnamese `Căn cứ pháp lý` / `Mã nguồn` in the English UI.
- Orphaned i18n keys `pages.assessmentConversation.bar.pause/pausing/resume/resuming` are no longer used (controls say Stop / Continue assessment); the control still uses `PauseIcon` next to the "Stop" label, which design should confirm.
- `role="status"` is set on every historic runtime notice, so a screen reader may re-announce old notices; review whether only the newest should be live.
- `selectable-rule-list` hides the requirement/rule id behind a tooltip; confirm this is acceptable for customers who need the id.
- Gate results after the fix wave: `tsc --noEmit` clean; `check:contracts` pass; `check:business-logic-docs` pass (0 missing/invalid); `check-lcsp-426-coverage.mjs` OK (171 rows; `--final --phase P6/P1` still list the known IN_PROGRESS rows such as R113, R132, R138, R139, R161, R162, R165, R171); web `.test.ts` 589/590 and `.test.tsx` 299/319 pass. Remaining failures are pre-existing/environment: admin-pricing-bff (Windows `D:\D:` path), admin-billing-ui AdminShell (cwd path), assessment-discovery-interaction (5, mock lacks `runs`), assessment-preview-locale (1), compliance-rule-sets-page and admin cancellation/replace tests (12), legal-rule-output UI-15 (IntersectionObserver). The preview-locale, compliance-rule-sets and UI-15 failures were re-run on baseline commit 6753d926e and fail identically there.

## Known pre-existing failures (not caused by this work)
`assessment-discovery-interaction.test.tsx` (mock lacks `runs`), `legal-rule-output.test.tsx` UI-15 (IntersectionObserver in jsdom), `assessment-preview-locale.test.tsx`, `compliance-rule-sets-page.test.tsx` and the admin cancellation/replace tests (identical failures on baseline 6753d926e), `admin-billing-ui` AdminShell (cwd path), `admin-pricing-bff` (Windows `D:\D:` path), `live-evaluation-controls.web.test.ts` (no Python), `check:imports` (EPERM on `apps/api/.pytest_cache`), `tests/e2e/selected-rule-audit.spec.ts` (stale: opens the Overview tab).

## Status when work stopped (2026-11-29)
- Commits on branch: tokens 5971a6d36, shell b868c3923 + 18b4ce52e, rows/table fc5677aa9, states/tones c7932346f, P6.A e0df0bf0e, P6.BC cb334f9c2, P6.D 981016249, review/gate fix wave 7aa1ca595 (plus docs/matrix commits). Nothing is pushed; no PR opened.
- Matrix (P0: 5 BASELINED; P1: 15 VERIFIED, 4 BASELINED, 13 IN_PROGRESS; P2: 12 BASELINED; P3: 18 BASELINED; P4: 28 BASELINED, 1 IN_PROGRESS; P5: 21 BASELINED; P6: 17 VERIFIED, 19 IN_PROGRESS; P7: 16 BASELINED, 2 IN_PROGRESS).
- Gates after the fix wave: tsc OK, check:contracts OK, check:business-logic-docs OK, coverage validator OK (171 rows). Web tests: .test.ts 589/590, .test.tsx 299/319; every remaining failure is pre-existing or environment (checked against baseline 6753d926e for preview-locale, compliance-rule-sets, UI-15): admin-pricing-bff, admin-billing AdminShell, assessment-discovery-interaction, compliance-rule-sets/admin cancel-replace, preview-locale, legal-rule-output UI-15. check:imports could not run here (EPERM). `--final --phase P1` / `--phase P6` still fail on the IN_PROGRESS rows listed in Open items.
- Reviews done: P1.1+P1.2 cluster (fixed), P1.3 cluster (Important deferred: RED claim wording / hook-driven tests), one consolidated P1.4+P6 review (fixed in 7aa1ca595, scoped re-review: all addressed).
- Small nits left: R163 expectedBehavior still mentions the removed key common.states.loading.description; JSDoc in audit-run-state.ts:22 says "resuming"; only R060/R062 1280 captures were not viewed individually; the PauseIcon next to the "Stop" label.

## Next steps when resuming
1. Decide the open design questions above; open follow-up Jira tickets for P2–P5, P7 and the prototype-only rows (and get Jira keys for R044/R088/R090).
2. Finish R061 (Result Detail), R113/R132/R138/R139 evidence or dispositions, R161/R162/R165/R171 production wiring or dispositions.
3. Run check:imports in an environment without the .pytest_cache permission problem, then the whole-branch review before opening the PR.

## Not yet done (superseded by the sections above)
- Only the items in Next steps remain.

## Theme decision (2026-11-30, user)
The app is hard-pinned to the Light theme: `apps/web/src/app/layout.tsx` uses `defaultTheme="light" forcedTheme="light" enableSystem={false}` and the favicon no longer switches on `prefers-color-scheme`. The theme switches were removed from Settings (General) and from the admin account menu (`ADMIN_ACCOUNT_THEME_OPTIONS` config deleted). The `.dark` token block in `globals.css`, `ThemePreferenceControl` and `theme-preference.types.ts` are left in place but unused; delete them (and the now-unused `settingsHub.appearance.*` / `general.appearance` i18n keys) in a follow-up cleanup if the dark theme is permanently dropped.
