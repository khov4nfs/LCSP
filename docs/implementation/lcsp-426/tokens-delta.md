# LCSP-426 Light foundation token delta (matrix row R142)

Source: Figma "Visual foundation · LCSP Light" (node 1665-1516), screenshot `evidence/R142/figma-1440.png`. Figma has no variables (`get_variable_defs` returned `{}`), so values come from the frame layers. Only the `:root` (Light) block of `apps/web/src/app/globals.css` changed; `.dark` is untouched (asserted by `apps/web/tests/design-tokens-light.test.ts`).

## Token delta

| Figma value | Previous code value | New code value | Tokens touched |
|---|---|---|---|
| Canvas `#F3F7F9` | `#f5f7fa` | `#f3f7f9` | `--background` |
| Text `#172B3A` | `#101c29` | `#172b3a` | `--foreground`, `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` |
| Secondary text `#506579` (frame subtitle) | `#48586a` | `#506579` | `--muted-foreground` |
| Card border `#DCE5EA` (frame border) | `#d6dfe7` | `#dce5ea` | `--border` |
| Compliant `#166534` | `#15803d` | `#166534` | `--status-success` |
| Needs information `#925400` | `#d97706` | `#925400` | `--status-warning` |
| Non-compliant `#B42318` | `#dc2626` | `#b42318` | `--status-danger` |
| In progress `#2158B5` | `#4338ca` | `#2158b5` | `--status-info` |
| Primary `#087F75` | `#087f75` (`--brand`) | unchanged | none |

`-bg` / `-border` companions of the status tokens are unchanged. Contrast (WCAG, asserted >= 4.5:1): foreground on background 13.50, muted-foreground on background 5.60, muted-foreground on card 6.04, status text on its own bg: success 6.81, warning 5.56 (was 2.95 with `#d97706`), danger 6.01, info 6.00.

Deliberately not changed: `--sidebar-foreground` (`#101c29`) and `--sidebar-border` (`#d6dfe7`) (sidebar tokens are out of the ruling), `--metric-*-muted` (`#48586a`), `--primary`, `--destructive`, `--outcome-*`, `--status-running` (`#635bce`, so the "Running" tab/badge stays purple, not the new info blue), fonts, radius.

## Where consumed (Tailwind utility occurrences in `apps/web/src/**/*.{ts,tsx}`, by top-level area; counts include modifier/opacity variants)

| Utility | Total | Top areas |
|---|---|---|
| `bg-background` | 77 | admin 26, marketing 21, assessment-runtime 6, workspace 5, components/ui 5, billing 4, legal-library 2, components/molecules 2, app/workspace 2, app/preview-compliance 2, settings 1, auth 1 |
| `text-foreground` | 367 | admin 119, assessment-runtime 93, marketing 27, workspace 20, assessment-flow 18, tracking 17, components/molecules 17, settings 13, auth 13, components/ui 12, legal-library 6, artifacts 3 |
| `text-muted-foreground` | 857 | admin 332, assessment-runtime 174, settings 61, tracking 53, marketing 52, billing 35, assessment-flow 28, workspace 23, legal-library 23, components/ui 20, components/molecules 16, auth 15, artifacts 8 |
| `border-border` | 333 | admin 128, assessment-runtime 57, marketing 43, tracking 20, settings 16, workspace 15, assessment-flow 14, components/molecules 12, billing 10, auth 7, components/ui 5 |
| `text-status-{success,warning,danger,info}` | 70 | assessment-runtime 28, assessment-flow 16, components/molecules 11, admin 9, components/atoms 4, tracking 2 |
| `bg-status-{success,warning,danger,info}` | 75 | assessment-runtime 28, assessment-flow 19, admin 10, components/atoms 8, components/molecules 7, tracking 3 |

`body` also applies `bg-background text-foreground` and a gradient built from `--background`/`--card`/`--accent`, and a global `* { border-border }` rule, so every route shifts.

## Hardcoded legacy hex (not token-driven, not touched)

Components duplicating the old palette as arbitrary literals (`#101C29`, `#48586A`, `#D6DFE7`, `#DC2626`, `#D97706`) will NOT follow the new tokens: `features/marketing/components/*` (pricing-showcase, figma-*-section), `features/auth/components/molecules/auth-brand-panel.tsx`, `features/admin/components/molecules/{admin-overview-primitives,admin-operational-priorities-card,admin-recent-activity-card}.tsx`. They stay at the old shade until their own rows migrate them to tokens. No test asserts the old hex values.

## Open design decisions

(a) Font: Figma uses Inter; code uses Geist app-wide. Not changed here.
(b) `--primary` `#123e46` (dark teal buttons, "New assessment") vs Figma Primary `#087F75`. Decide with the Button-variants row R156 (P1.2).
(c) `--destructive` `#b91c1c` vs Figma Non-compliant `#B42318` (now `--status-danger`). Two near-identical reds coexist; decide with R156.
(d) Admin, auth, marketing, billing, settings and runtime screens share these tokens and shift slightly (canvas a touch cooler, text/muted/borders marginally different, warning is now a dark amber `#925400`, danger `#b42318`, info a blue instead of indigo). Reviewer should confirm that the darker warning/info/success text is acceptable on those surfaces.
