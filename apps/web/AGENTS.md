<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Next.js Web App Agent Instructions (`apps/web`)

- Findings verification: a copied tool `references` suffix must stay out of the explanation while structured evidence counts, source links, and ordinary inline citations remain available.

- Payment-decision verification: require a current exact-code recipient preview before crediting; invalidate it when the code changes; require full external-refund acknowledgement/reference; verify closed receipts are read-only on desktop/mobile. A refund record never claims to initiate a bank transfer.

- For a TanStack Query key with active and cache-only observers, share the same fetchable query options and disable automatic fetching for cache-only observers. Verify that invalidation still refetches when both observers are mounted.

## 1. Role & Scope
`apps/web` contains the Next.js App Router frontend. It enforces Atomic Design boundaries, isolated feature modules, Zod-validated forms, and strict Server/Client boundary separation.

---

## 2. Layer Responsibilities & Contrastive Examples

### Layer A: Shared UI Primitives (`components/ui` & `components/{atoms,molecules,organisms}`)
- **Role**: Domain-neutral, presentation-only components.
- **Rule**: NEVER import from `features/*` and NEVER call business APIs.

```tsx
// ❌ BAD: UI Atom importing from a feature module and fetching data
import { useAssessmentQuery } from "@/features/assessment/hooks";

export function BadgeAtom() {
  const { data } = useAssessmentQuery(); // ❌ Domain-specific logic in shared UI
  return <span>{data?.title}</span>;
}

// ✅ GOOD: Dumb presentation component controlled purely via props
interface StatusBadgeProps {
  label: string;
  variant: "default" | "success" | "warning";
}

export function StatusBadge({ label, variant }: StatusBadgeProps) {
  return <span className={badgeVariants({ variant })}>{label}</span>;
}
```

### Layer B: Feature Modules (`features/<feature>/`)
- **Structure**:
  ```
  features/<feature>/
  ├── components/{molecules,organisms}/  # Feature UI composition
  ├── hooks/                             # TanStack Query (*-queries.ts)
  ├── schemas/                           # Zod validation schemas
  └── types/                             # Local types
  ```
- **Rule**: NEVER inline `z.object({...})` in component files. ALWAYS store form schemas in sibling `schemas/`.
- **Rule**: NEVER build forms using manual `useState` field maps. ALWAYS use `react-hook-form` + `zod` via `FormProvider`.

```tsx
// ❌ BAD: Inlining Zod schema and using ad hoc useState for form management
export function EditProfileForm() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const schema = z.object({ email: z.string().email() }); // ❌ Inlined schema
  ...
}

// ✅ GOOD: Importing schema from schemas/ and binding via react-hook-form
import { editProfileSchema, type EditProfileFormData } from "../schemas/edit-profile.schema";

export function EditProfileForm() {
  const form = useForm<EditProfileFormData>({
    resolver: zodResolver(editProfileSchema),
  });
  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)}>
        <FormField name="email" ... />
      </form>
    </FormProvider>
  );
}
```

### Layer C: Server Layer & Upstream BFF Proxy (`lib/server/`)
- **Rule**: Upstream server helpers MUST use `import 'server-only'`. NEVER import into Client Components (`'use client'`).
- **Rule**: NEVER prefix private API keys or database tokens with `NEXT_PUBLIC_`.

```typescript
// ✅ GOOD: Guaranteed server-only execution
import 'server-only';

export async function requestUpstreamApi(path: string, options: RequestInit) {
  const baseUrl = process.env.LCSP_API_BASE_URL;
  // Upstream fetch logic
}
```

---

## 3. Styling & Internationalization Invariants

### Tailwind CSS v4.3 Policy
- **Rule**: Use canonical Tailwind v4.3 utilities over arbitrary values.
- ❌ **BAD**: `min-h-[18rem]`, `rounded-[2px]`, `min-h-[100dvh]`
-  **GOOD**: `min-h-72`, `rounded-sm`, `min-h-dvh`

### Zero Hardcoded Text Copy
- **Rule**: All user-facing strings must resolve from `@lcsp/i18n`.
- ❌ **BAD**: `<button>Lưu thay đổi</button>`
-  **GOOD**: `<button>{t("common.actions.save")}</button>`

---

## 4. Verification Checklist (Before declaring complete)

- [ ] For billing contract dependency changes, open authenticated Admin Usage and Model Reconciliation under Webpack to catch Node-only imports in the browser bundle.

- [ ] For assessment contract dependency changes, verify the full Webpack build and open authenticated Admin Tracking in Chromium.

- [ ] For Windows dev launcher changes, start via `pnpm --dir apps/web dev`, open a localized page in Chromium, and verify the global CSS request and page both succeed.

- [ ] For cache-write pricing, verify aggregate/5m/1h effective rates all appear in review and match the request; inactive TTL draft fields cannot block flat mode, and bounded replacements show/pin their existing end.

- [ ] For future-price cancellation, verify no mutation before explicit confirmation, retained context after failure, expected-version submission, cancelled history retention and desktop/mobile reflow.
- [ ] Run fast scoped test for changed file: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test <path-to-test>` (~1s)
- [ ] Check for unneeded arbitrary Tailwind classes: `rg '-\[' apps/web/src`
- [ ] Verify form schemas reside strictly in `schemas/` directories.
- [ ] Verify explanatory comments are added on all changed code, especially BFF proxies, server actions, and core form state logic.
- [ ] Verify all display text uses `@lcsp/i18n` translation keys.
- [ ] For form validation changes, verify field accessible names remain stable after errors appear; connect separate error text using aria-describedby and aria-invalid.
- [ ] For fields labeled UTC, verify formatting under a non-UTC process/browser time zone.
- [ ] For async dialog saves, close and reopen during a pending request; late feedback must not close or overwrite the newer draft.
- [ ] For Assessment, switch EN and VI in the browser. Interface labels should change while the stored rule, question and report content stays the same. Verify the rule selection can be submitted from a catalog with no translation readiness fields.
- [ ] For ADMIN live telemetry, verify the browser uses a dedicated `/api/admin/**` SSE route, forwards one `x-correlation-id` across the BFF, and never subscribes to customer `/api/workspace/runtime-events`.
- [ ] Catalog browser fixtures must provide the pinned Legal Source document before rules can load; keep import disabled until that dependency resolves.
- [ ] For legal-relation excerpts, verify that a sentence crossing a PDF page break renders continuously while quoted numbered items and lettered points retain separate lines. Cover both hierarchy and fallback content.
- [ ] For document rechunk, delay the POST and version refetch independently. Verify the dialog closes, the row blocks duplicate submission, and the processing badge stays stable through queueing. Verify rejection restores the previous status and completion shows the server result.
- [ ] For unresolved legal-relation targets, verify that standalone labels such as `Khoản 3 Điều 60` capitalize their leading keyword and that the evidence preserves in-sentence casing.
- [ ] For document-scoped catalog actions, select rules in one tab and verify that preparation and activation in another tab cannot include them. Verify catalog-wide manifests separately.
- [ ] For role-separated customer/ADMIN routes, stop rendering on profile verification failure and reject unknown role strings instead of treating them as an authenticated customer.
- [ ] For PAT dialog changes, verify dismissal during step-up prevents a later write and a failed post-save read retries only the status read.
- [ ] For nested Settings confirmation dialogs at narrow or enlarged text sizes, verify child content remains readable inside the scroll body and Escape restores focus to a mounted parent control.
- [ ] For customer Billing, verify history shows VND in both layouts, the quote labels paid VND and received credits separately, and resuming an existing order sends no create request.
- [ ] For customer Usage, verify quick periods preserve applied filters without submitting advanced drafts, and both history layouts distinguish a recorded zero debit from a missing receipt.
- [ ] For Admin dashboards, render real zero metrics and empty charts as zero/empty; never substitute fixture totals through truthy fallbacks. Match every displayed metric label to its persisted source.

- For Admin provider-key forms, verify key fields and mutation variables clear after successful save; existing keys are never read back, and blank optional agent roles inherit the required default.
- For usage charts, rank full-period API aggregates rather than paginated invocations; preserve missing-token gaps, exact integer labels, and the date window when drilling into history.
- In Admin usage, filter users by normalized email and choose assessments by name; keep opaque IDs in technical details only. Verify chart drilldown prepopulates the email filter and missing resources never fall back to a raw ID in business labels.
- **Business-Oriented UI (Zero Technical Leakage)**: Never display raw `SCREAMING_SNAKE_CASE` enums (`EFFECTIVE`, `NOT_APPLICABLE`, `ACTIVITY_RECORDED`, `HUMAN_PROVIDED`, etc.), raw canonical locators (`art-7::cl-5`), UUIDs, SHA-256 hashes, `Schema`, or `Snapshot` IDs in user-facing UI; always map to localized business copy and format dates with `Intl.DateTimeFormat`.
- **Legal Provision & Reference Presentation**: When showing legal citations or provisions, render the full hierarchical structure (`Điều X. ...` → `Khoản Y. ...` → `Điểm Z. ...`) with reflowed wording (`LegalProvisionHeading`) and referenced provisions (`LegalRuleReferencePreview`) when available—never just a bare locator or raw PDF line-broken snippet.
- **Base UI `Select` & Deep Breadcrumbs**: Always pass `items` to Base UI `<Select>` so closed triggers display localized labels rather than raw values (`ALL`); register deeper in-page navigation levels in shell breadcrumbs (`useAdminBreadcrumbTrail` / `useWorkspaceBreadcrumbTrail`) and remove redundant inline back links.

- [ ] For reconciliation UI, distinguish PRICING_PENDING from held unknown execution, explain same-wallet AI waiting without implying an account ban, keep missing monetary receipts unknown, hide no-usage actions for completed usage/IN_FLIGHT, and verify stacked dialog identity plus narrow-screen content access.

## Billing presentation verification

- Keep VND payment amounts separate from order credit units. Verify null units remain unknown, large integers remain exact, and reconciliation labels do not imply that a pending order has already credited the wallet.
- For long payment dialogs, verify initial focus does not scroll past the customer section; the title/close control must stay visible while the body scrolls on mobile.
- Billing workbench verification: restore validated tab/filter/page state through reload and back/forward, include search in export/cache identity, and neutralize CSV formula operators behind Unicode/control whitespace. Check computed control heights rather than animated popup geometry.

- Provider configuration verification: preserve providerType in public-view-to-form mapping; never copy hasApiKey into writes. Verify draft model discovery, saved-key quota checks, independent monitoring save and request-history prefill without replacing a message ID with a provider request ID.

- AI form dirty-state verification: initial load, opening editors and switching tabs stay clean; only real edits mark dirty; successful save and reverting an edit clear it. Optional role controls and undefined secret slots must use a stable baseline without serializing key material or blank role mappings.

- Overview chart verification: preserve all buckets of the selected reporting interval, scale to observed counts, render zero as zero height and verify full bucket dates in tooltips on desktop/mobile.
- Findings verification: keep each pinned document locator in one row, retain each rule result inside that row's detail, and show a recorded non-applicable decision consistently in the badge, summary, and conclusion.
- Monitoring verification: baseline the first SSE snapshot and reconnect without replaying packets. Preserve unknown samples and show the source scope for host and container measurements.

- Customer billing verification: wallet available/reserved balances and model usage debits must display credits; VND is reserved for payment orders and transfers. Check both Billing and Usage in the customer browser flow.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
- Verify the activation dialog names only server-rejected originals and never enables activation while any server blocker remains.
