# Figma → Code Design System Rules (LCSP `apps/web`)

Rules for implementing Figma designs (via the Figma MCP) in this repo. Read together with `CLAUDE.md` (Tailwind policy, Atomic Design boundaries, brand, forms, i18n) and `docs/design/lcsp-next-component-registry.md` (Figma node ↔ component map). Verified against the code on 2026-11-29.

Figma file: `eQOlQ9FcIGOOjlCqDZEQWd` (LCSP-Wireframes). Final visual authority: **08 Final SaaS UI — Light** (`1662-658`). Dark/archived frames are obsolete.

## 1. Token definitions

**Single source:** `apps/web/src/app/globals.css` (559 lines), Tailwind v4 CSS-first. There is no `tailwind.config.*`, no JSON token file and no token-transformation pipeline (no Style Dictionary). Tokens are hand-maintained CSS variables.

Three layers, in this order inside the file:

```css
@import "tailwindcss";
@import "tw-animate-css";
@import "shadcn/tailwind.css";
@custom-variant dark (&:is(.dark *));

@theme inline {                       /* 1. expose variables as Tailwind utilities */
  --font-sans: var(--font-geist-sans);
  --color-brand: var(--brand);
  --color-status-success-bg: var(--status-success-bg);
  --radius-lg: var(--radius);
}
:root {                               /* 2. Light values (aligned to Figma "08 … Light") */
  --radius: 0.75rem;
  --background: #f5f7fa;  --foreground: #101c29;
  --primary: #123e46;     --brand: #087f75;
  --status-success: #15803d; --status-success-bg: #f0fdf4; --status-success-border: #bbf7d0;
}
.dark { --brand: #46d5b5; /* … */ }   /* 3. Dark overrides (theme still supported; Figma is Light-only) */
```

Token families (use the semantic name, never the hex):

| Family | Variables → utilities | Use for |
|---|---|---|
| Surface/text | `--background --foreground --card --popover --muted --accent --secondary --primary` (+ `-foreground`) → `bg-background`, `text-muted-foreground` … | page, cards, text |
| Border/input/ring | `--border --input --ring` | `border-border`, focus rings |
| Brand | `--brand --brand-foreground --brand-deep --brand-mint` | accents, primary brand surfaces |
| Status tones | `--status-{success,warning,danger,info}` + `-bg` + `-border` | `StatusBadge`, alerts |
| Outcome | `--outcome-{compliant,non-compliant,unresolved,not-applicable,not-evaluated}` | legal outcome chips/charts |
| Run status | `--status-{completed,running,draft}` | lifecycle indicators |
| Sidebar/chart | `--sidebar-*`, `--chart-1..5` | shell, charts |
| Feature surfaces | `--bento-*`, `--metric-attention-*`, `--metric-ready-*`, `--setup-*` | dashboard metric cards, setup panels |
| Admin | `--admin-status-*`, `--admin-warning-*`, `--admin-danger-*` | admin module only |
| Radius | `--radius: 0.75rem`; `rounded-sm…4xl` derived via `calc(var(--radius) * k)` | all rounding |
| Fonts | `--font-sans/--font-heading` = Geist, `--font-mono` = Geist Mono (loaded in `app/layout.tsx` with `next/font/google`) | typography |

**Mapping a Figma variable (`get_variable_defs`) to code:**
1. Find the existing CSS variable whose value matches (grep `globals.css` for the hex). Use it.
2. If none matches and the Figma variable is a real design token, add it in all three layers (`@theme inline`, `:root`, `.dark`) with a semantic name; don't add one-off hex values to components.
3. Never write raw hex/rgb in TSX. (Known exception to avoid copying: a hero gradient literal near `globals.css:247`.)

Spacing and type sizes use Tailwind's default scale (no custom spacing tokens).

## 2. Component library

Layers (enforced by `CLAUDE.md` and `pnpm run check:imports`):

| Layer | Path | Contents |
|---|---|---|
| shadcn primitives | `apps/web/src/components/ui/` | alert, avatar, badge, button, card, checkbox, collapsible, dialog, dropdown-menu, empty, field, input, input-otp, label, radio-group, select, separator, sheet, skeleton, sonner, spinner, switch, table, textarea, tooltip |
| Shared atoms | `apps/web/src/components/atoms/` | `lcsp-logo`, `status-badge`, `copy-text-button`, `meta-footer` |
| Shared molecules | `apps/web/src/components/molecules/` | `panel-state`, `quick-action-row`, `next-metric-card`, `collection-metric-card`, `document-gallery-card`, `form-text-field`, `form-select-field`, `chat-message`, `chat-interaction-bar`, `request-detail`, `response-form`, `work-disclosure`, … |
| Shared organisms | `apps/web/src/components/organisms/` | `document-collection`, `confirm-access-dialog` |
| Providers | `apps/web/src/components/providers/` | locale, query, theme |
| Feature composition | `apps/web/src/features/<feature>/components/{molecules,organisms}/` | domain UI (`workspace`, `assessment-flow`, `assessment-runtime`, `admin`, `auth`, `billing`, `legal-library`, `marketing`, `settings`, `tracking`, `artifacts`) |

Component architecture:
- shadcn style **`base-nova`** on **`@base-ui/react`** primitives (not Radix); `components.json` has `rsc: true`, `iconLibrary: lucide`, aliases `@/components`, `@/components/ui`, `@/lib/utils`.
- Variants with **`cva`**, class merging with `cn()` from `@/lib/utils` (`clsx` + `tailwind-merge`).
- Value sets as `as const` objects with derived types (no enums/unions):

```tsx
export const STATUS_BADGE_TONES = { success: "success", warning: "warning", danger: "danger", info: "info", neutral: "neutral" } as const;
export type StatusBadgeTone = (typeof STATUS_BADGE_TONES)[keyof typeof STATUS_BADGE_TONES];
const TONE_CLASSES: Record<StatusBadgeTone, string> = {
  [STATUS_BADGE_TONES.success]: "border-status-success-border bg-status-success-bg text-status-success",
  /* … */
};
```
- Types/schemas/config live in sibling dirs (`types/`, `schemas/`, `config/`), e.g. `features/workspace/schemas/rename-assessment.schema.ts`.
- Forms: `react-hook-form` + `zod` via `@hookform/resolvers/zod`; fields via `ui/field` (`Field`, `FieldLabel`, `FieldError`).
- Server state: TanStack Query hooks in `*-queries.ts` (`@/lib/api/workspace-queries`); client calls through `apiRequest`; BFF code in `apps/web/src/lib/server`; mock payloads in `apps/web/src/public/assets/mocks`.
- Copy: keys from `@lcsp/i18n` (`packages/i18n/src/locales/{en,vi}`), resolved with `resolveAppMessage` from `@/lib/i18n`. Never hardcode display text taken from a Figma frame — add keys in **both** locales.
- Business-logic functions need the five-heading JSDoc (see `AGENTS.md`).

**Documentation:** no Storybook. The component↔Figma registry is `docs/design/lcsp-next-component-registry.md`; update it when adding a shared component mapped to a Figma master. Tests: `apps/web/tests/*.test.ts(x)` (`node:test` + `tsx` + `jsdom`) and Playwright in `tests/e2e/`.

**Workflow for a Figma frame → code:**
1. `get_design_context` + `get_screenshot` for the node; treat output (React+Tailwind) as a reference only.
2. Look in the registry and in `components/{ui,atoms,molecules,organisms}` for an existing match; **extend** it (new `cva` variant or prop) rather than creating a page-specific copy.
3. Map Figma colors/radius/type to existing tokens (section 1); strings to i18n keys; icons to Lucide (section 5); brand to `LCSPLogo`.
4. Place reusable, domain-neutral parts in `components/*`; domain composition in `features/<f>/components/*`.
5. Capture the result at 1440/1280/768/390 and compare with the Figma screenshot.

## 3. Frameworks & libraries

| Area | Choice |
|---|---|
| Framework | Next.js 16.4 (App Router, RSC, Turbopack default), React 19.3, TypeScript |
| Styling | Tailwind CSS 4.3 via `@tailwindcss/postcss` (`postcss.config.mjs`), `tw-animate-css`, `shadcn/tailwind.css` |
| UI primitives | `@base-ui/react`, shadcn 4 (`base-nova`) |
| Utilities | `class-variance-authority`, `clsx`, `tailwind-merge` |
| State/data | `@tanstack/react-query`, `zustand`, `react-hook-form`, `zod` 4 |
| Theming | `next-themes` (class strategy, `.dark`) |
| Toasts | `sonner` |
| Build | `next build` (prebuild builds `@lcsp/contracts` and `@lcsp/i18n`); pnpm workspace monorepo; `transpilePackages: ["@lcsp/contracts","@lcsp/i18n"]` |
| Lint/checks | eslint 9 + `eslint-config-next`; root `check:imports`, `check:contracts`, `check:architecture` (dependency-cruiser), `check:dead-code` (knip) |

## 4. Asset management

- Brand assets: `apps/web/public/brand/` — `lcsp-lockup-{light,dark}.svg`, `lcsp-mark-{light,dark}.svg`, `lcsp-apple-touch-icon.png`, `evidence-constellation.svg`. Referenced by absolute URL `/brand/...` and rendered only through `LCSPLogo` (`components/atoms/lcsp-logo.tsx`, variants `mark|lockup`, sizes `sm|md|lg`, theme-aware light/dark files).
- Other static: `apps/web/public/assets/figma/settings/` (Figma-exported settings assets); `apps/web/src/public/assets/icons/{github,google}.svg` (provider logos).
- Raster/remote images use `next/image` (`LCSPLogo`, `repository-connection-result.tsx`, `mfa-qr-preview.tsx`). No CDN configuration in `next.config.ts`; no custom image optimization settings (Next defaults).
- Mock JSON: only under `apps/web/src/public/assets/mocks/`.
- When exporting from Figma (`download_assets`): SVG for vector, PNG for raster; put brand marks only in `public/brand/` from the DS Brand nodes (`1104:31791`, `1105:31795`, `1106:31809`); never redraw them.

## 5. Icon system

- **Lucide** (`lucide-react`), imported per icon with the `…Icon` suffix, sized by the parent's `[&_svg]` rules (default `size-4` inside `Button`):

```tsx
import { ArrowRightIcon, CheckIcon } from "lucide-react";
<Button><ArrowRightIcon data-icon="inline-end" />{label}</Button>
```
- Button spacing uses `data-icon="inline-start|inline-end"` (see `ui/button.tsx`); override size with a `size-*` class only when Figma differs.
- Provider logos (GitHub/Google) are SVG files in `src/public/assets/icons`; the git-provider mark is wrapped by `components/molecules/git-provider-identity.tsx`.
- No icon sprite or custom icon font; no naming convention beyond Lucide's. Map Figma icons to the closest Lucide icon; the product logo is never a Lucide icon.

## 6. Styling approach

- **Tailwind utility classes only**, no CSS Modules, no CSS-in-JS. Global CSS is limited to `globals.css` (base layer, theme, tokens, a few shared rules).
- Canonical Tailwind v4.3 utilities over arbitrary values (`min-h-dvh`, `min-h-72`, `rounded-sm`); arbitrary values only with no built-in equivalent (`clamp()`, `ch`, token not in scale). Before finishing: `rg -- '-\[' <changed tsx>`. Note that shadcn-generated files in `components/ui` already contain `-[min(var(--radius-md),10px)]` style values; do not copy that pattern into new feature code.
- Compose with `cn("base", cond && "x", className)`; variants via `cva`.
- States: `focus-visible:ring-3 focus-visible:ring-ring/50`, `disabled:opacity-50`, `aria-invalid:*`, `aria-expanded:*` (see `buttonVariants`).
- Dark mode: `dark:` variant on `.dark` class; semantic tokens should make most components theme-agnostic.
- **Responsive:** mobile-first Tailwind breakpoints (`sm md lg xl`). Required verification widths: 1440, 1280, 768, 390. No horizontal overflow, no clipped controls. Use `min-h-dvh` for full-height shells.
- Typography: Geist via `font-sans`; Geist Mono via `font-mono`; use Tailwind text scale and the Figma weights mapped to `font-medium/semibold`.

## 7. Project structure

```
apps/
  web/                         # Next.js app (@lcsp/web)
    src/app/                   # routes: (admin) (auth) (workspace) [locale] api/ ... + globals.css, layout.tsx
    src/components/{ui,atoms,molecules,organisms,providers}
    src/features/<feature>/{components/{molecules,organisms},config,schemas,types,utils,hooks,stores}
    src/lib/{api,server,http,session,i18n.ts,locale.ts,utils.ts}
    src/public/assets/{mocks,icons}
    public/{brand,assets/figma}
    tests/                     # node:test web tests
  api/                         # backend API + prisma
packages/
  contracts/                   # shared value sets, DTO contracts (@lcsp/contracts)
  i18n/                        # locales en/vi + resolver (@lcsp/i18n)
tests/e2e/                     # Playwright (playwright.config.ts, baseURL :3100)
docs/design/                   # component registry, this file
```

Assessment routes: `src/app/(workspace)/assessments/{page,new/page,[id]/page,[id]/provenance/page,[id]/report/page}.tsx`; feature code in `features/{workspace,assessment-flow,assessment-runtime}`.

Feature patterns:
- Route pages stay thin and delegate to a feature organism.
- Organisms compose molecules; molecules compose `ui/*` and shared atoms; hooks/queries sit beside the feature or in `lib/api/*-queries.ts`.
- Shared constants and API/domain value sets come from `@lcsp/contracts/<module>`; SCREAMING_SNAKE_CASE values.
- API envelope `{ ok, data } | { ok:false, problem }`; handled in `apiRequest`.

## Do / Don't checklist for Figma-driven changes

- Do reuse an existing component and extend its variants; update the component registry.
- Do resolve every visible string, aria-label and placeholder through `@lcsp/i18n` in `en` and `vi`.
- Do use semantic tokens; add a token in `@theme inline` + `:root` + `.dark` if a design token is genuinely new.
- Do render product branding only via `LCSPLogo` with the Figma-exported assets.
- Don't paste Figma-generated Tailwind with hard-coded hex, pixel arbitrary values, or inline strings.
- Don't implement dark, archived or evidence-graph frames; don't invent states or data not in the backend contract.
- Don't put mock data, schemas or static config inside components.
- Prefix shell commands with `rtk` per `RTK.md` when it is installed (it is not on PATH on this machine as of 2026-11-29).
