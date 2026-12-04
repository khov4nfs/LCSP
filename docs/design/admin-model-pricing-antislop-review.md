# Admin Model Pricing: antislop receipt

2026-12-04. DURING mode explicitly selected for this session.

## Design Read

An operational pricing workbench for LCSP Admins using the existing financial UX spine. **ENERGY 1 / RHYTHM 2 / MOTION 1**.

Sources: root `DESIGN.md`, `docs/planning-artifacts/ux-designs/ux-LCSP-2026-11-24-shared-wallet/DESIGN.md`, existing production theme tokens and primitives. The assessment dashboard's stat-led composition does not drive this pricing task.

- Model identity and customer input/output rates are the focal point. Credits per million tokens match the editing form; exact microcredits remain in inspection.
- One compact inventory replaces four KPI cards. Counts describe model routes, not unique models.
- Desktop comparison has five columns; narrow screens use model records. Historical data keeps its explicit table-local scrolling.
- Optional filters and active tabs survive query reloads. Creation is a deliberate dialog action.
- Existing teal indicates the primary action/selection. Warning/danger states indicate actual missing coverage or errors. Settings, refresh, add and filter icons denote real actions.
- Existing LCSP type tokens remain; tabular numerals support comparison. No new font, brand, logo, decorative asset or navigation destination. Flat surfaces and modal elevation express hierarchy; no new glow, glass or animation.

## Evidence and limits

- Production-page reproducer confirmed RED before the compact summary/mobile-record implementation, then GREEN. Related UI/form tests: **13 PASS**.
- Real Chrome: **1440, 768, 390, 320px**. Tabs, keyboard, filters/reset, inspection/Escape, exact price payload, failed-submit retention, both themes and reduced motion pass.
- Browser-reproduced filter remount closed the panel on apply. Page-owned open/tab state fixes it; the browser test retains the reproducer.
- Measured text contrast across **48 screens: minimum 5.60:1**. Earlier active/scope green labels measured **3.43:1**; they now use theme ink.
- Plugin contrast checker: new field/focus token pairs are **6.04:1 / 4.88:1 light**, **8.61:1 / 10.14:1 dark**, above the 3:1 non-text threshold.
- Mobile fields/actions are at least 44px high; desktop fields 40px. At 390px, 200% text reflow passes the page-overflow assertion.
- Typecheck, focused ESLint, business documentation checker and its five tests, `git diff --check`: PASS.
- Browser screenshots use isolated HTTP fixtures. They prove UI behavior, not live tariffs, settlement, provider or wallet correctness. No assessment or pricing mutation against the local DB was performed by these checks.

## Delivery Gate

### Hard Gate

- R-02 PASS: no decorative em dashes in newly edited UI copy; server identifiers remain data.
- R-03 PASS: four widths, distinct mobile records, fully visible tab labels, page-overflow assertions, 44px mobile targets.
- R-17 PASS: real overview projections; browser fixture scope explicitly labelled.
- R-18 PASS: no testimonials, people or endorsements introduced.
- R-23 PASS: existing brand/navigation reused; no new visual assets invented.
- R-24 PASS: existing settings destination and real tab panels.
- R-25 PASS: measured text plus field/focus contrast evidence above; green-label regression retained.
- R-26 PASS: refresh, filters/reset, inspect/copy and creation handlers retained; redesigned flow exercised in Chrome.
- R-27 PASS: loading, filtered-empty, empty and error regression coverage; loading geometry follows the new page.
- R-28 PASS: no FAQ in this operational surface.
- R-32 PASS: keyboard tab navigation, Enter, Escape and focus behavior verified.
- R-33 PASS: UI implemented directly in source with patches, not source-rewriting scripts.
- R-34 PASS: all four tabs and creation dialog verified in both themes.
- R-35 PASS: production components run in real Chrome; focused regressions and typecheck pass.
- R-36 PASS: no new security/compliance/performance claims.
- R-37 PASS: existing LCSP direction and explicit dials declared before implementation.
- R-38 PASS: no invented product content; test fixtures documented.
- R-39 PASS: native labelled controls, accessible tab/dialog primitives, targets and reduced-motion behavior verified.
- R-40 PASS: no new media/third-party script; loading placeholder retained; no unmeasured performance claim.

### Purpose Gate

- R-01 PASS: no new gradients/glows; established shell tokens unchanged.
- R-04 PASS: icons represent actual settings, refresh, add, filter and status operations.
- R-06 PASS: existing LCSP typography; rate emphasis serves comparison, not technical decoration.
- R-07 PASS: no background grid or texture.
- R-08 PASS: no decorative CTA arrows.
- R-09 PASS: runtime posture is factual text, not a headline-duplicating badge.
- R-10 PASS: no new glass surfaces.
- R-12 PASS: data surfaces flat; existing modal elevation denotes focus.
- R-13 PASS: no new glow.
- R-14 PASS: KPI card row replaced with compact operational context.
- R-19 PASS: no decorative automatic motion; reduced-motion dialog has transition-property none.
- R-22 PASS: no generic illustration.

### Liveliness

- Dials PASS: ENERGY 1 / RHYTHM 2 / MOTION 1 follows the financial UX spine.
- Consistency PASS: compact context leads to a larger comparison surface, without repeated card rhythm.
- Focal point PASS: model identity and customer rates lead the screen.
- Whitespace PASS: separates context, navigation and comparison; filters occupy space only when opened.
- Accent PASS: existing teal marks creation and selection.
- Identity PASS: exact credits, explicit coverage gaps and inspectable financial provenance serve LCSP's workflow.
- Design Read PASS: declared before implementation and recorded above.

### Craftsmanship and quality locks

- C-1 PASS: major decisions have task-based reasons in Design Read.
- C-2 PASS: no dead controls introduced; existing operations preserved.
- C-3 PASS: every section serves comparison, filtering, creation or inspection.
- C-4 PASS: widths, themes, keyboard, reduced motion and data states verified.
- C-5 PASS: no fabricated claims/metrics; test fixture boundary stated.
- R-05 PASS: no dashboard/hero/bento/pricing-tier template.
- R-11 PASS: restrained control/table radii; no universal pills.
- R-15 PASS: concrete pricing/settings action labels.
- R-16 PASS: no marketing buzzwords.
- R-20 PASS: composition follows the model tariff/coverage task.
- R-21 PASS: existing theme choice retained; no forced dark default.
- R-29 PASS: existing neutrals/teal plus meaningful warning/danger states.
- R-30 PASS: no external product layout clone.
- R-31 PASS: reasons for layout, typography, surfaces, icons and accent documented above.

No commit/push performed for this redesign. The three local rollout plans remain excluded from Git.
