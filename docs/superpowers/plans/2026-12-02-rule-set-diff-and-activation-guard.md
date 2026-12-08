# Rule Set Diff and Activation Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an Admin see how a Rule Set differs from the previous one, be warned (and server-blocked) when a publication would drop rules from the current ACTIVE Rule Set, and start a new selection from the current ACTIVE results.

**Architecture:** One pure diff function (`diffRuleSets`) compares `{assessmentRuleId, contentDigest}` fingerprints. Stored Rule Sets supply fingerprints from `AssessmentRule` rows; a candidate publication supplies them by hashing its packet rules with the same function activation uses. `ActivatePreparedRulesHandler` is split so its validation/packet assembly is shared by `activate` (which gains an acknowledgement guard) and a new read-only `preview`. Two read endpoints (rule set diff, active baseline) and a web layer (BFF routes, query hooks, molecules/organisms) sit on top. No Prisma schema change.

**Tech Stack:** NestJS + CQRS + Prisma (apps/api, Jest), zod contracts (packages/contracts, Jest), Next.js App Router + TanStack Query (apps/web, `node:test` + tsx + JSDOM), `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-02-rule-set-diff-and-activation-guard-design.md`

## Global Constraints

- Commit messages must match `<type>(scope): LCSP-999 <description>` (husky `check-commit-message`). Every commit ends with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Do not add TypeScript enums or direct string-literal unions. Use `as const` objects and derive types. Contract values are `SCREAMING_SNAKE_CASE`. Run `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b'` on changed files before finishing.
- Every new or changed business function (API handlers/services/domain, frontend feature logic) carries a JSDoc block with exactly these headings: **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:**. Run `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` at the end. Never regenerate the baseline.
- JSON controllers return `{ ok: true, data }` via `resultEnvelope`; failures use `problemException` / `catalogFailure` with HTTP status equal to `problem.status`.
- `apps/web`: BFF code uses `lib/server` helpers (`requireSessionToken`, `upstreamRequest`, `validatedUpstreamJson`, `problemJson`); client calls use `apiValidated`; TanStack Query hooks live in `*-queries.ts`; schemas in `schemas/`, types in `types/`, constants in `config/`; feature components in `features/admin/components/{molecules,organisms}`.
- All customer-facing copy comes from `@lcsp/i18n` keys (en and vi). No hardcoded display strings.
- Tailwind v4.3: use built-in utilities, not arbitrary values, when an equivalent exists. After frontend work run `rg -- '-\[' <changed tsx files>`.
- `CLAUDE.md` asks for an `rtk` prefix on shell commands; `rtk` was not installed when this plan was written. Use it where it exists, otherwise run the plain command.
- After changing `packages/contracts`, run `pnpm run build:runtime-packages` once before API tests.
- Do not touch `apps/api/src/modules/legal-rule-catalog/presentation/http/LCSP.code-workspace` (unrelated, untracked).

## File Structure

| File | Responsibility |
|---|---|
| `packages/contracts/src/compliance-rule-set/rule-set-diff.ts` (new) | Diff kinds, entry/diff schemas |
| `packages/contracts/src/legal-rule-catalog/activation-guard.ts` (new) | Preview + active-baseline schemas, baseline statuses |
| `packages/contracts/src/legal-rule-catalog/index.ts` (modify) | New error code, `acknowledgeRemovals` request field, re-export |
| `apps/api/src/modules/compliance-rule-set/domain/rule-set-diff.ts` (new) | Pure `diffRuleSets` |
| `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.ts` (new) | Load/compute rule fingerprints |
| `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/compliance-rule-set-diff.loader.ts` (new) | Diff between two stored Rule Sets |
| `apps/api/src/modules/compliance-rule-set/application/queries/get-compliance-rule-set-diff/*` (new) | CQRS query + handler |
| `apps/api/src/modules/legal-rule-catalog/application/commands/activate-prepared-rules/activate-prepared-rules.handler.ts` (modify) | Shared `assemble`, guard, `preview` |
| `apps/api/src/modules/legal-rule-catalog/application/services/activation-removal-guard.ts` (new) | `assertRemovalsAcknowledged` |
| `apps/api/src/modules/legal-rule-catalog/application/services/active-baseline.service.ts` (new) | Baseline resolution |
| `apps/web/src/lib/api/rule-set-diff-queries.ts` (new) | Query/mutation hooks |
| `apps/web/src/features/admin/{config,types,utils}/rule-set-diff*.ts` (new) | Constants, props types, gate + baseline functions |
| `apps/web/src/features/admin/components/molecules/rule-set-diff-*.tsx` (new) | Summary + rule row |
| `apps/web/src/features/admin/components/organisms/{rule-set-diff-panel,activation-removal-warning}.tsx` (new) | Diff list; guard section |

---

### Task 1: Contracts

**Files:**
- Create: `packages/contracts/src/compliance-rule-set/rule-set-diff.ts`
- Create: `packages/contracts/src/legal-rule-catalog/activation-guard.ts`
- Modify: `packages/contracts/src/compliance-rule-set/index.ts` (add export)
- Modify: `packages/contracts/src/legal-rule-catalog/index.ts` (error code at line ~37, request schema at line ~822, export at end)
- Test: `packages/contracts/test/rule-set-diff.spec.ts`

**Interfaces:**
- Produces: `RULE_SET_DIFF_CHANGE_KINDS`, `ruleSetDiffEntrySchema`, `ruleSetDiffSchema`, `RuleSetDiff`; `ACTIVE_BASELINE_ITEM_STATUSES`, `legalRuleActivationPreviewSchema`, `LegalRuleActivationPreview`, `activeBaselineSchema`, `ActiveBaseline`; `LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED`; optional `acknowledgeRemovals` on `legalRuleActivationRequestSchema`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/contracts/test/rule-set-diff.spec.ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_SET_DIFF_CHANGE_KINDS,
  ruleSetDiffSchema,
} from "../src/compliance-rule-set/index.ts";
import {
  ACTIVE_BASELINE_ITEM_STATUSES,
  LEGAL_RULE_CATALOG_ERRORS,
  activeBaselineSchema,
  legalRuleActivationPreviewSchema,
  legalRuleActivationRequestSchema,
} from "../src/legal-rule-catalog/index.ts";

const digest = "a".repeat(64);
const uuid = "00000000-0000-4000-8000-000000000001";
const baseRequest = {
  expectedRevision: 1,
  idempotencyKey: uuid,
  results: [{ ruleId: uuid, resultId: uuid, revision: 1 }],
};
const diff = {
  baseRuleSetVersionId: uuid,
  candidateRuleSetVersionId: null,
  added: 0,
  removed: 1,
  changed: 0,
  unchanged: 2,
  overlap: 2,
  entries: [
    {
      assessmentRuleId: "r1",
      concept: "Logging",
      kind: RULE_SET_DIFF_CHANGE_KINDS.REMOVED,
      baseDigest: digest,
      candidateDigest: null,
    },
  ],
};

describe("rule set diff contracts", () => {
  it("accepts a consistent diff and rejects one whose entries disagree with the counts", () => {
    expect(ruleSetDiffSchema.parse(diff)).toEqual(diff);
    expect(ruleSetDiffSchema.safeParse({ ...diff, removed: 0 }).success).toBe(
      false,
    );
  });

  it("keeps acknowledgeRemovals optional on the activation request", () => {
    expect(legalRuleActivationRequestSchema.safeParse(baseRequest).success).toBe(
      true,
    );
    expect(
      legalRuleActivationRequestSchema.parse({
        ...baseRequest,
        acknowledgeRemovals: true,
      }).acknowledgeRemovals,
    ).toBe(true);
    expect(
      legalRuleActivationRequestSchema.safeParse({
        ...baseRequest,
        acknowledgeRemovals: "yes",
      }).success,
    ).toBe(false);
  });

  it("exposes the guard error code and strict preview/baseline shapes", () => {
    expect(LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED).toBe(
      "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",
    );
    expect(
      legalRuleActivationPreviewSchema.safeParse({
        diff,
        activeRuleSetVersionId: uuid,
        removedCount: 1,
        requiresAcknowledgement: true,
      }).success,
    ).toBe(true);
    expect(
      activeBaselineSchema.safeParse({
        activeRuleSetVersionId: uuid,
        items: [
          {
            ruleId: null,
            legalRuleId: "LR-1",
            status: ACTIVE_BASELINE_ITEM_STATUSES.MISSING,
            resultId: null,
            revision: null,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      activeBaselineSchema.safeParse({
        activeRuleSetVersionId: null,
        items: [],
        extra: 1,
      }).success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @lcsp/contracts test -- rule-set-diff.spec.ts`
Expected: FAIL (modules/exports not found).

- [ ] **Step 3: Implement**

`packages/contracts/src/compliance-rule-set/rule-set-diff.ts`:

```ts
import { z } from "zod";

/** How one Assessment Rule differs between a base and a candidate Rule Set. */
export const RULE_SET_DIFF_CHANGE_KINDS = {
  ADDED: "ADDED",
  REMOVED: "REMOVED",
  CHANGED: "CHANGED",
} as const;
export type RuleSetDiffChangeKind =
  (typeof RULE_SET_DIFF_CHANGE_KINDS)[keyof typeof RULE_SET_DIFF_CHANGE_KINDS];

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();

export const ruleSetDiffEntrySchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  concept: z.string(),
  kind: z.enum(RULE_SET_DIFF_CHANGE_KINDS),
  baseDigest: digest.nullable(),
  candidateDigest: digest.nullable(),
});

export const ruleSetDiffSchema = z
  .strictObject({
    baseRuleSetVersionId: z.uuid().nullable(),
    candidateRuleSetVersionId: z.uuid().nullable(),
    added: count,
    removed: count,
    changed: count,
    unchanged: count,
    /** Rules whose identifier exists on both sides; zero means the two sets share no identity. */
    overlap: count,
    entries: z.array(ruleSetDiffEntrySchema),
  })
  .refine(
    (value) =>
      value.entries.length === value.added + value.removed + value.changed,
    { message: "Diff entries must equal added + removed + changed" },
  );
export type RuleSetDiff = z.infer<typeof ruleSetDiffSchema>;
```

Add to `packages/contracts/src/compliance-rule-set/index.ts` after the `reactivation.ts` export: `export * from "./rule-set-diff.ts";`

`packages/contracts/src/legal-rule-catalog/activation-guard.ts`:

```ts
import { z } from "zod";
import { ruleSetDiffSchema } from "../compliance-rule-set/rule-set-diff.ts";

/** Whether an ACTIVE result can be carried into a new selection unchanged. */
export const ACTIVE_BASELINE_ITEM_STATUSES = {
  CURRENT: "CURRENT",
  STALE: "STALE",
  MISSING: "MISSING",
} as const;
export type ActiveBaselineItemStatus =
  (typeof ACTIVE_BASELINE_ITEM_STATUSES)[keyof typeof ACTIVE_BASELINE_ITEM_STATUSES];

export const legalRuleActivationPreviewSchema = z.strictObject({
  diff: ruleSetDiffSchema,
  activeRuleSetVersionId: z.uuid().nullable(),
  removedCount: z.number().int().nonnegative(),
  requiresAcknowledgement: z.boolean(),
});
export type LegalRuleActivationPreview = z.infer<
  typeof legalRuleActivationPreviewSchema
>;

export const activeBaselineItemSchema = z.strictObject({
  /** This catalog's LegalRule id, or null when the rule no longer exists in the catalog. */
  ruleId: z.uuid().nullable(),
  legalRuleId: z.string().min(1),
  status: z.enum(ACTIVE_BASELINE_ITEM_STATUSES),
  /** CURRENT: the ACTIVE result. STALE: the catalog's latest result, if any. MISSING: null. */
  resultId: z.uuid().nullable(),
  revision: z.number().int().positive().nullable(),
});
export const activeBaselineSchema = z.strictObject({
  activeRuleSetVersionId: z.uuid().nullable(),
  items: z.array(activeBaselineItemSchema),
});
export type ActiveBaseline = z.infer<typeof activeBaselineSchema>;
```

In `packages/contracts/src/legal-rule-catalog/index.ts`:
1. Add `REMOVAL_ACKNOWLEDGEMENT_REQUIRED: "LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED",` to `LEGAL_RULE_CATALOG_ERRORS` (after `VERSION_EXISTS`).
2. In `legalRuleActivationRequestSchema` (the `z.strictObject({ expectedRevision, idempotencyKey, results })`), add `acknowledgeRemovals: z.boolean().optional(),`.
3. Append at the end of the file: `export * from "./activation-guard.ts";`

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @lcsp/contracts test -- rule-set-diff.spec.ts && pnpm run check:contracts`
Expected: PASS, no literal-value violations.

- [ ] **Step 5: Commit**

```bash
pnpm run build:runtime-packages
git add packages/contracts
git commit -m "feat(contracts): LCSP-999 add rule set diff, activation preview and baseline contracts" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Diff engine and fingerprint helpers

**Files:**
- Create: `apps/api/src/modules/compliance-rule-set/domain/rule-set-diff.ts`
- Create: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.ts`
- Test: `apps/api/src/modules/compliance-rule-set/domain/rule-set-diff.spec.ts`
- Test: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.spec.ts`

**Interfaces:**
- Consumes: `RULE_SET_DIFF_CHANGE_KINDS` (Task 1).
- Produces:
  - `interface RuleFingerprint { assessmentRuleId: string; contentDigest: string; concept: string }`
  - `interface RuleSetDiffResult { added: number; removed: number; changed: number; unchanged: number; overlap: number; entries: Array<{ assessmentRuleId: string; concept: string; kind: RuleSetDiffChangeKind; baseDigest: string | null; candidateDigest: string | null }> }`
  - `diffRuleSets(base: readonly RuleFingerprint[], candidate: readonly RuleFingerprint[]): RuleSetDiffResult`
  - `packetRuleFingerprints<R extends { assessmentRuleId: string; concept: string }>(rules: readonly R[]): RuleFingerprint[]`
  - `loadRuleSetFingerprints(tx, ruleSetVersionId): Promise<RuleFingerprint[]>`
  - `loadActiveRuleSet(tx): Promise<{ ruleSetVersionId: string; rules: RuleFingerprint[] } | null>`

- [ ] **Step 1: Write the failing engine test**

```ts
// rule-set-diff.spec.ts
import { describe, expect, it } from "@jest/globals";
import { RULE_SET_DIFF_CHANGE_KINDS as K } from "@lcsp/contracts/compliance-rule-set";
import { diffRuleSets, type RuleFingerprint } from "./rule-set-diff.js";

const fp = (id: string, digest: string, concept = id): RuleFingerprint => ({
  assessmentRuleId: id,
  contentDigest: digest.repeat(64).slice(0, 64),
  concept,
});

describe("diffRuleSets", () => {
  it("classifies added, removed, changed and unchanged rules", () => {
    const result = diffRuleSets(
      [fp("a", "1"), fp("b", "2"), fp("c", "3")],
      [fp("b", "2"), fp("c", "9"), fp("d", "4")],
    );
    expect(result).toMatchObject({
      added: 1,
      removed: 1,
      changed: 1,
      unchanged: 1,
      overlap: 2,
    });
    expect(result.entries.map((e) => [e.assessmentRuleId, e.kind])).toEqual([
      ["a", K.REMOVED],
      ["c", K.CHANGED],
      ["d", K.ADDED],
    ]);
    const changed = result.entries.find((e) => e.kind === K.CHANGED)!;
    expect(changed.baseDigest).toBe("3".repeat(64));
    expect(changed.candidateDigest).toBe("9".repeat(64));
  });

  it("is independent of input order", () => {
    const base = [fp("a", "1"), fp("b", "2")];
    const candidate = [fp("b", "3"), fp("c", "4")];
    expect(diffRuleSets([...base].reverse(), [...candidate].reverse())).toEqual(
      diffRuleSets(base, candidate),
    );
  });

  it("reports everything as added against an empty base and zero overlap", () => {
    const result = diffRuleSets([], [fp("a", "1"), fp("b", "2")]);
    expect(result).toMatchObject({ added: 2, removed: 0, overlap: 0 });
  });

  it("reports nothing for two empty sets", () => {
    expect(diffRuleSets([], [])).toEqual({
      added: 0,
      removed: 0,
      changed: 0,
      unchanged: 0,
      overlap: 0,
      entries: [],
    });
  });

  it("rejects duplicate identifiers inside one side", () => {
    expect(() => diffRuleSets([fp("a", "1"), fp("a", "2")], [])).toThrow(
      /duplicate assessmentRuleId a/,
    );
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/domain/rule-set-diff.spec.ts`
Expected: FAIL (cannot find module `./rule-set-diff.js`).

- [ ] **Step 3: Implement the engine**

```ts
// rule-set-diff.ts
import {
  RULE_SET_DIFF_CHANGE_KINDS as K,
  type RuleSetDiffChangeKind,
} from "@lcsp/contracts/compliance-rule-set";

export interface RuleFingerprint {
  assessmentRuleId: string;
  contentDigest: string;
  concept: string;
}

export interface RuleSetDiffResult {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
  overlap: number;
  entries: Array<{
    assessmentRuleId: string;
    concept: string;
    kind: RuleSetDiffChangeKind;
    baseDigest: string | null;
    candidateDigest: string | null;
  }>;
}

/**
 * Business purpose: Show an Admin exactly which Assessment Rules a Rule Set publication adds, removes or changes relative to another Rule Set.
 *
 * Business rules:
 * - Rules are matched by assessmentRuleId; a rule is CHANGED only when its content digest differs.
 * - Output depends only on the two inputs, never on their order, so a preview and a later comparison agree.
 * - An identifier repeated inside one side is a data defect and is rejected rather than silently collapsed.
 *
 * Execution flow:
 * 1. Index each side by assessmentRuleId.
 * 2. Walk the union of identifiers in sorted order and classify each as ADDED, REMOVED, CHANGED or unchanged.
 * 3. Count the identifiers present on both sides as overlap.
 *
 * Failure cases:
 * - A duplicate assessmentRuleId within base or candidate throws an Error; callers surface it as an integrity failure.
 *
 * Side effects:
 * - Pure computation; reads and writes nothing.
 */
export function diffRuleSets(
  base: readonly RuleFingerprint[],
  candidate: readonly RuleFingerprint[],
): RuleSetDiffResult {
  const baseById = indexById(base, "base");
  const candidateById = indexById(candidate, "candidate");
  const ids = [...new Set([...baseById.keys(), ...candidateById.keys()])].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const result: RuleSetDiffResult = {
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 0,
    overlap: 0,
    entries: [],
  };
  for (const id of ids) {
    const before = baseById.get(id);
    const after = candidateById.get(id);
    if (before && after) result.overlap += 1;
    if (!before && after) {
      result.added += 1;
      result.entries.push({
        assessmentRuleId: id,
        concept: after.concept,
        kind: K.ADDED,
        baseDigest: null,
        candidateDigest: after.contentDigest,
      });
    } else if (before && !after) {
      result.removed += 1;
      result.entries.push({
        assessmentRuleId: id,
        concept: before.concept,
        kind: K.REMOVED,
        baseDigest: before.contentDigest,
        candidateDigest: null,
      });
    } else if (before && after) {
      if (before.contentDigest !== after.contentDigest) {
        result.changed += 1;
        result.entries.push({
          assessmentRuleId: id,
          concept: after.concept,
          kind: K.CHANGED,
          baseDigest: before.contentDigest,
          candidateDigest: after.contentDigest,
        });
      } else result.unchanged += 1;
    }
  }
  return result;
}

function indexById(rules: readonly RuleFingerprint[], side: string) {
  const byId = new Map<string, RuleFingerprint>();
  for (const rule of rules) {
    if (byId.has(rule.assessmentRuleId))
      throw new Error(`duplicate assessmentRuleId ${rule.assessmentRuleId} in ${side}`);
    byId.set(rule.assessmentRuleId, rule);
  }
  return byId;
}
```

- [ ] **Step 4: Run engine test — expect PASS**

Same command as Step 2.

- [ ] **Step 5: Write the failing fingerprint test**

```ts
// rule-set-fingerprints.spec.ts
import { describe, expect, it, jest } from "@jest/globals";
import {
  loadActiveRuleSet,
  loadRuleSetFingerprints,
  packetRuleFingerprints,
} from "./rule-set-fingerprints.js";
import { canonicalJson, sha256Hex } from "../../domain/compliance-rule-set-integrity.validator.js";

describe("rule set fingerprints", () => {
  it("hashes a packet rule exactly like activation stores contentDigest", () => {
    const rule = { assessmentRuleId: "a", concept: "Logging", extra: { z: 1, a: 2 } };
    expect(packetRuleFingerprints([rule])).toEqual([
      {
        assessmentRuleId: "a",
        concept: "Logging",
        contentDigest: sha256Hex(canonicalJson(rule)),
      },
    ]);
  });

  it("reads stored rule fingerprints for one rule set", async () => {
    const findMany = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([
      { assessmentRuleId: "a", contentDigest: "d", concept: "C" },
    ]);
    const tx = { assessmentRule: { findMany } } as never;
    expect(await loadRuleSetFingerprints(tx, "rs-1")).toEqual([
      { assessmentRuleId: "a", contentDigest: "d", concept: "C" },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: { ruleSetVersionId: "rs-1" },
      select: { assessmentRuleId: true, contentDigest: true, concept: true },
    });
  });

  it("returns null when no Rule Set is ACTIVE", async () => {
    const tx = {
      complianceRuleSetVersion: { findFirst: jest.fn<() => Promise<null>>().mockResolvedValue(null) },
    } as never;
    expect(await loadActiveRuleSet(tx)).toBeNull();
  });
});
```

- [ ] **Step 6: Run — expect FAIL; implement**

```ts
// rule-set-fingerprints.ts
import { ArtifactLifecycleState, type Prisma } from "@prisma/client";
// Use the SAME canonicalJson/sha256Hex import the activation service uses for `contentDigest`
// (see compliance-rule-set-activation.service.ts lines ~40-50) so digests are identical.
import {
  canonicalJson,
  sha256Hex,
} from "../../domain/compliance-rule-set-integrity.validator.js";
import type { RuleFingerprint } from "../../domain/rule-set-diff.js";

/**
 * Business purpose: Fingerprint the Assessment Rules of a candidate publication the same way activation will store them, so a preview matches the published result.
 *
 * Business rules:
 * - contentDigest is the SHA-256 of the canonical JSON of the whole authored rule, identical to `AssessmentRule.contentDigest`.
 *
 * Execution flow:
 * 1. Hash each rule; keep its identifier and concept for display.
 *
 * Failure cases:
 * - None; pure transformation of already validated packet rules.
 *
 * Side effects:
 * - Pure; no persistence access.
 */
export function packetRuleFingerprints<
  R extends { assessmentRuleId: string; concept: string },
>(rules: readonly R[]): RuleFingerprint[] {
  return rules.map((rule) => ({
    assessmentRuleId: rule.assessmentRuleId,
    concept: rule.concept,
    contentDigest: sha256Hex(canonicalJson(rule)),
  }));
}

/**
 * Business purpose: Read the persisted Assessment Rule identities and digests of one stored Rule Set for comparison.
 *
 * Business rules:
 * - Only the rule set named is read; lifecycle state does not matter because history stays comparable.
 *
 * Execution flow:
 * 1. Select identifier, digest and concept for every rule of the Rule Set.
 *
 * Failure cases:
 * - Persistence errors propagate; an unknown Rule Set yields an empty list (callers check existence first).
 *
 * Side effects:
 * - Read-only query.
 */
export async function loadRuleSetFingerprints(
  tx: Prisma.TransactionClient,
  ruleSetVersionId: string,
): Promise<RuleFingerprint[]> {
  return tx.assessmentRule.findMany({
    where: { ruleSetVersionId },
    select: { assessmentRuleId: true, contentDigest: true, concept: true },
  });
}

/**
 * Business purpose: Find the single ACTIVE Rule Set and its rules so a publication can be compared with what customers use today.
 *
 * Business rules:
 * - At most one Rule Set is ACTIVE (partial unique index); none means a first publication.
 *
 * Execution flow:
 * 1. Locate the ACTIVE version. 2. Load its rule fingerprints.
 *
 * Failure cases:
 * - Returns null when nothing is ACTIVE; persistence errors propagate.
 *
 * Side effects:
 * - Read-only queries.
 */
export async function loadActiveRuleSet(tx: Prisma.TransactionClient) {
  const active = await tx.complianceRuleSetVersion.findFirst({
    where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
    select: { id: true },
  });
  if (!active) return null;
  return {
    ruleSetVersionId: active.id,
    rules: await loadRuleSetFingerprints(tx, active.id),
  };
}
```

Run: `pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.spec.ts src/modules/compliance-rule-set/domain/rule-set-diff.spec.ts`
Expected: PASS. If the first test fails because the activation service imports `canonicalJson`/`sha256Hex` from a different module than the validator, switch the import in `rule-set-fingerprints.ts` to that module.

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/compliance-rule-set
git commit -m "feat(api): LCSP-999 add rule set diff engine and fingerprint helpers" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Extract shared packet assembly from the activate handler (pure refactor)

**Files:**
- Modify: `apps/api/src/modules/legal-rule-catalog/application/commands/activate-prepared-rules/activate-prepared-rules.handler.ts`

**Interfaces:**
- Produces (private to the handler, used by Tasks 4 and 5):
  - `ACTIVATION_TRANSACTION_OPTIONS` (module const)
  - `private async assemble(tx, catalogId, request, cid): Promise<AssembledActivation>` where `AssembledActivation = { first, packet, validation, manifest }`

No behaviour change; the existing unit test (`activate-prepared-rules.handler.spec.ts`) and the Postgres integration spec must stay green.

- [ ] **Step 1: Confirm assembly is read-only**

Run: `rg -n "tx\.\w+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)|\\\$executeRaw" apps/api/src/modules/compliance-rule-set/infrastructure/persistence/selected-scope-authority.ts apps/api/src/modules/legal-rule-catalog/application/services/legal-rule-catalog.service.ts apps/api/src/modules/compliance-rule-set/infrastructure/persistence/legal-source-snapshot.service.ts`
Expected: no write inside `requireSelectedScopeAuthorization`, `entries`, `lock` (only `FOR UPDATE` select), `hydrate`, or `loadSelected`. If any of those writes, STOP and report: preview cannot reuse `assemble` safely.

- [ ] **Step 2: Move the transaction body into `assemble`**

In the handler file, add near the top (after `ACTIVATION_TRANSACTION_TIMEOUT_MS`):

```ts
// Why: Publishing a full catalog (hundreds of results) re-reads the catalog, checks every scope approval and
// writes every requirement, rule and localization job; Prisma's 5-second default expired midway.
// How: Give this rare Admin publication (and its read-only preview) its own bounded ceiling, like import and preparation do.
// Invariant: A timeout still rolls back everything and keeps the current ACTIVE Rule Set.
const ACTIVATION_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  timeout: ACTIVATION_TRANSACTION_TIMEOUT_MS,
  maxWait: 10_000,
} as const;

type AssembledActivation = {
  first: Awaited<ReturnType<LegalRuleCatalogService["entries"]>>;
  packet: ReturnType<typeof complianceRuleSetPacketSchema.parse>;
  validation: ReturnType<typeof validateComplianceRuleSetPacket>;
  manifest: SelectedActivationContext["selectedPreparationResults"];
};

const sortedResults = (results: LegalRuleActivationRequest["results"]) =>
  [...results].sort((left, right) => left.ruleId.localeCompare(right.ruleId));
```

Add `type LegalRuleActivationRequest` to the `@lcsp/contracts/legal-rule-catalog` import.

Replace `execute` with this, moving the current lines 95-212 (everything from `await this.catalogs.lock(...)` through `if (validation.failures.length || !packet.assessmentRules.length) catalogFailure(...)`) **verbatim** into the new private method (replace `requested` with `sortedResults(request.results)` computed once at the top of the method):

```ts
  async execute(
    command: ActivatePreparedRulesCommand,
  ): Promise<LegalRuleActivationResult> {
    const { catalogId, request, actor, correlationId: cid } = command;
    const requestDigest = sha256Hex(
      canonicalJson({
        catalogId,
        expectedRevision: request.expectedRevision,
        results: sortedResults(request.results),
      }),
    );
    return this.prisma.$transaction(async (tx) => {
      const { first, packet, validation, manifest } = await this.assemble(
        tx,
        catalogId,
        request,
        cid,
      );
      return legalRuleActivationResultSchema.parse(
        await this.activation.commitSelected(
          tx,
          {
            idempotencyKey: request.idempotencyKey,
            requestDigest,
            ruleSetDigest: sha256Hex(canonicalJson(packet)),
            packet,
            resolved: validation.resolved,
            legalSource: {
              id: first.catalog.legalSourceVersionId,
              version: first.catalog.legalSourceVersion.version,
            },
            selectedPreparationResults: manifest,
            correlationId: cid,
          },
          actor,
        ),
      );
    }, ACTIVATION_TRANSACTION_OPTIONS);
  }

  /**
   * Business purpose: Validate an Admin's selected results and assemble the exact Rule Set packet they would publish, shared by publication and its read-only preview so the two can never disagree.
   *
   * Business rules:
   * - Every requested result must be the current, successful, fingerprint-matching revision of an eligible catalog rule with at least one Assessment Rule, pinned to the catalog's Legal Source Version.
   * - Each output passes selected-result validation, independently reviewed scope authority, and Rule Set integrity validation against the pinned source.
   * - Nothing outside the explicit selection is included and no AI is rerun.
   *
   * Execution flow:
   * 1. Lock the catalog revision and verify the requested identities against current catalog entries.
   * 2. Lock the selected PreparationRule artifacts, re-read freshness, and validate each persisted output.
   * 3. Hydrate the exact source, require scope authorization, combine the chosen requirements, rules and relations, and validate the packet.
   *
   * Failure cases:
   * - Stale, failed, zero-rule, duplicate, incompatible or source-invalid selections reject with RESULT_INVALID (422); a stale revision rejects with STALE.
   *
   * Side effects:
   * - Holds the catalog and artifact row locks until the caller's transaction ends; writes nothing.
   */
  private async assemble(
    tx: Prisma.TransactionClient,
    catalogId: string,
    request: LegalRuleActivationRequest,
    cid: string,
  ): Promise<AssembledActivation> {
    const requested = sortedResults(request.results);
    // ... lines 95-212 of the original execute body, unchanged, ending with:
    //   if (validation.failures.length || !packet.assessmentRules.length)
    //     catalogFailure(E.RESULT_INVALID, cid, 422);
    return { first, packet, validation, manifest };
  }
```

Delete the old inline Why/How comment block and options object at the end of the old `execute` (now `ACTIVATION_TRANSACTION_OPTIONS`).

- [ ] **Step 3: Verify nothing changed**

Run: `pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/legal-rule-catalog/application/commands/activate-prepared-rules src/modules/legal-rule-catalog/application/services/preparation-rule-command-dispatch.spec.ts`
Expected: PASS (the transaction-options test still sees `{isolationLevel, timeout, maxWait}`).
Then run the Postgres integration spec `preparation-rule-activation.postgres.integration.spec.ts` the way CI does (disposable DB on port 55448, db `lcsp_r2_activation`). That spec **skips itself** when the DB is absent, so confirm it actually ran (not "skipped") before treating this refactor as verified. Also `pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json`.

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/modules/legal-rule-catalog
git commit -m "refactor(api): LCSP-999 share activation packet assembly between publish and preview" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Server-enforced removal guard on `activate`

**Files:**
- Create: `apps/api/src/modules/legal-rule-catalog/application/services/activation-removal-guard.ts`
- Test: `apps/api/src/modules/legal-rule-catalog/application/services/activation-removal-guard.spec.ts`
- Modify: `activate-prepared-rules.handler.ts`
- Modify: `apps/api/src/modules/legal-rule-catalog/application/services/preparation-rule-activation.postgres.integration.spec.ts`
- Modify (find with the grep in Step 6): other tests/e2e that replace a larger ACTIVE set with a smaller one

**Interfaces:**
- Consumes: `diffRuleSets`, `packetRuleFingerprints`, `loadActiveRuleSet` (Task 2); `assemble` (Task 3); `LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED`, `request.acknowledgeRemovals` (Task 1).
- Produces: `assertRemovalsAcknowledged(diff: { removed: number }, acknowledged: boolean | undefined, correlationId: string): void` (throws a 422 problem).

- [ ] **Step 1: Write the failing guard test**

```ts
// activation-removal-guard.spec.ts
import { describe, expect, it } from "@jest/globals";
import { LEGAL_RULE_CATALOG_ERRORS as E } from "@lcsp/contracts/legal-rule-catalog";
import { assertRemovalsAcknowledged } from "./activation-removal-guard.js";

const status = (fn: () => void) => {
  try {
    fn();
  } catch (error) {
    return {
      status: (error as { getStatus(): number }).getStatus(),
      body: JSON.stringify((error as { getResponse(): unknown }).getResponse()),
    };
  }
  return null;
};

describe("assertRemovalsAcknowledged", () => {
  it("rejects with 422 when rules are removed and nothing was acknowledged", () => {
    for (const ack of [undefined, false]) {
      const rejected = status(() => assertRemovalsAcknowledged({ removed: 2 }, ack, "cid"));
      expect(rejected?.status).toBe(422);
      expect(rejected?.body).toContain(E.REMOVAL_ACKNOWLEDGEMENT_REQUIRED);
    }
  });

  it("passes when acknowledged or when nothing is removed", () => {
    expect(status(() => assertRemovalsAcknowledged({ removed: 2 }, true, "cid"))).toBeNull();
    expect(status(() => assertRemovalsAcknowledged({ removed: 0 }, undefined, "cid"))).toBeNull();
  });
});
```

- [ ] **Step 2: Run — expect FAIL; implement**

```ts
// activation-removal-guard.ts
import { LEGAL_RULE_CATALOG_ERRORS as E } from "@lcsp/contracts/legal-rule-catalog";
import { catalogFailure } from "./legal-rule-catalog-shared.js";

/**
 * Business purpose: Stop a publication from silently dropping Assessment Rules that the current ACTIVE Rule Set applies to new assessments.
 *
 * Business rules:
 * - Because every publication is a full snapshot of the selected results, any rule present in ACTIVE but absent from the candidate is a removal.
 * - An Admin may proceed only by explicitly acknowledging the removals in the same request.
 * - No removals, or no ACTIVE version to compare with, never requires acknowledgement.
 *
 * Execution flow:
 * 1. Read the removed count of the diff against ACTIVE.
 * 2. Reject when it is above zero and the request did not carry `acknowledgeRemovals: true`.
 *
 * Failure cases:
 * - Rejects with LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED (HTTP 422); the caller's transaction rolls back and ACTIVE is unchanged.
 *
 * Side effects:
 * - None beyond throwing a typed problem.
 */
export function assertRemovalsAcknowledged(
  diff: { removed: number },
  acknowledged: boolean | undefined,
  correlationId: string,
): void {
  if (diff.removed > 0 && acknowledged !== true)
    catalogFailure(E.REMOVAL_ACKNOWLEDGEMENT_REQUIRED, correlationId, 422);
}
```

Run: `pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/legal-rule-catalog/application/services/activation-removal-guard.spec.ts` → PASS.

- [ ] **Step 3: Wire the guard into the handler**

In `activate-prepared-rules.handler.ts`:

Add imports:
```ts
import { acquireComplianceRuleSetActivationLock } from "../../../../compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.service.js";
import { diffRuleSets } from "../../../../compliance-rule-set/domain/rule-set-diff.js";
import {
  loadActiveRuleSet,
  packetRuleFingerprints,
} from "../../../../compliance-rule-set/infrastructure/persistence/rule-set-fingerprints.js";
import { assertRemovalsAcknowledged } from "../../services/activation-removal-guard.js";
```
(`acquireComplianceRuleSetActivationLock` is exported from the same file that already provides `ComplianceRuleSetActivation`; extend that existing import instead of adding a duplicate.)

In `execute`, after `assemble(...)` and before `commitSelected`, add `await this.requireRemovalsAcknowledged(tx, request, packet, cid);` and add the method:

```ts
  /**
   * Business purpose: Refuse to replace the ACTIVE Rule Set with a publication that drops rules unless the Admin explicitly accepted that.
   *
   * Business rules:
   * - An idempotent replay of an already-committed request is never re-judged; commitSelected returns the original result or rejects a changed digest.
   * - The comparison is made under the global activation lock so the ACTIVE version cannot change between this check and the supersession in commitSelected.
   * - Only rules present in ACTIVE and absent from the candidate count as removals.
   *
   * Execution flow:
   * 1. Skip when an activation record already exists for the request's idempotency key.
   * 2. Take the activation lock and read the ACTIVE Rule Set's rule fingerprints.
   * 3. Diff the candidate packet against it and require acknowledgement when rules would be removed.
   *
   * Failure cases:
   * - Removals without `acknowledgeRemovals: true` reject with a 422 problem and the transaction rolls back.
   *
   * Side effects:
   * - Acquires the transaction-scoped activation advisory lock; writes nothing.
   */
  private async requireRemovalsAcknowledged(
    tx: Prisma.TransactionClient,
    request: LegalRuleActivationRequest,
    packet: AssembledActivation["packet"],
    cid: string,
  ) {
    const replay = await tx.complianceRuleSetActivationRecord.findUnique({
      where: { idempotencyKey: request.idempotencyKey },
      select: { id: true },
    });
    if (replay) return;
    await acquireComplianceRuleSetActivationLock(tx);
    const active = await loadActiveRuleSet(tx);
    if (!active) return;
    assertRemovalsAcknowledged(
      diffRuleSets(active.rules, packetRuleFingerprints(packet.assessmentRules)),
      request.acknowledgeRemovals,
      cid,
    );
  }
```

- [ ] **Step 4: Update the existing integration spec and add guard coverage**

In `preparation-rule-activation.postgres.integration.spec.ts`, inside the test `filters exact persisted results, atomically replaces ACTIVE, ...` (around line 660), replace
`const replacementRequest = activationRequest(positiveOne);` with:

```ts
      const unacknowledgedReplacement = activationRequest(positiveOne);
      const rejectedRemoval = await preparation
        .activate(catalogId, unacknowledgedReplacement, actorId, correlationId)
        .catch((error: unknown) => error);
      expect(
        JSON.stringify((rejectedRemoval as { getResponse(): unknown }).getResponse()),
      ).toContain("LEGAL_RULE_REMOVAL_ACKNOWLEDGEMENT_REQUIRED");
      expect(
        await prisma.complianceRuleSetVersion.findMany({
          where: { lifecycleState: "ACTIVE" },
          select: { id: true },
        }),
      ).toEqual([{ id: first.ruleSetVersionId }]);
      const replacementRequest = {
        ...activationRequest(positiveOne),
        acknowledgeRemovals: true,
      };
```

- [ ] **Step 5: Run**

Run the guard spec, handler spec and the Postgres integration spec (see Task 3 Step 3; confirm it executed rather than skipped).
Expected: PASS; the replacement now needs the flag.

- [ ] **Step 6: Find and fix other callers that replace a bigger ACTIVE set with a smaller one**

Run: `rg -n "assessment-rules/activate|\.activate\(" apps/api/src/modules/assessment/infrastructure/persistence/pinned-legal-citation.postgres.integration.spec.ts apps/api/test/vietnamese-corpus-lifecycle.e2e-spec.ts tests/e2e/admin/admin-selected-rule-preparation.spec.ts tests/e2e/admin/admin-m19-preparation-lifecycle.spec.ts`
For each call that publishes while another Rule Set is ACTIVE and the new selection omits rules of that Rule Set, add `acknowledgeRemovals: true` to the request. Calls that publish with no ACTIVE version, or a superset, need no change. Run each touched spec (DB specs only count if they actually ran).

- [ ] **Step 7: Commit**

```bash
git add apps/api tests
git commit -m "feat(api): LCSP-999 require acknowledgement when a publication removes active rules" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Read-only activation preview endpoint

**Files:**
- Modify: `activate-prepared-rules.handler.ts` (add `preview`)
- Modify: `apps/api/src/modules/legal-rule-catalog/application/services/preparation-rule.service.ts` (add `previewActivation`, after `activate` at line ~465)
- Modify: `apps/api/src/modules/legal-rule-catalog/presentation/http/legal-rule-catalog.controller.ts` (route after `activate`, line ~193)
- Modify: `preparation-rule-activation.postgres.integration.spec.ts` (preview + parity)

**Interfaces:**
- Produces: `ActivatePreparedRulesHandler.preview(command: ActivatePreparedRulesCommand): Promise<LegalRuleActivationPreview>`; `PreparationRuleService.previewActivation(catalogId, request, actor, cid): Promise<LegalRuleActivationPreview>`; `POST /admin/legal-rule-catalog/:catalogId/assessment-rules/activation-preview`.

- [ ] **Step 1: Write the failing integration test (parity)**

In the same Postgres integration test, after `first` is activated and before the replacement section, add:

```ts
      const preview = await preparation.previewActivation(
        catalogId,
        activationRequest(positiveOne),
        actorId,
        correlationId,
      );
      expect(preview).toMatchObject({
        activeRuleSetVersionId: first.ruleSetVersionId,
        removedCount: 3,
        requiresAcknowledgement: true,
      });
      expect(
        await prisma.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: sourceVersionId },
        }),
      ).toBe(1); // preview wrote nothing
```

And after the successful `replacement` activation, add the parity assertion:

```ts
      const storedDigests = new Map(
        (
          await prisma.assessmentRule.findMany({
            where: { ruleSetVersionId: replacement.ruleSetVersionId },
            select: { assessmentRuleId: true, contentDigest: true },
          })
        ).map((row) => [row.assessmentRuleId, row.contentDigest]),
      );
      const previewedAdds = preview.diff.entries.filter((e) => e.kind === "ADDED");
      expect(previewedAdds.length).toBe(storedDigests.size);
      for (const entry of previewedAdds)
        expect(entry.candidateDigest).toBe(storedDigests.get(entry.assessmentRuleId));
```
(Use `RULE_SET_DIFF_CHANGE_KINDS.ADDED` from the contracts import instead of the literal.)

Run the integration spec — expect FAIL (`previewActivation` is not a function).

- [ ] **Step 2: Implement `preview` on the handler**

```ts
  /**
   * Business purpose: Show an Admin, before they confirm, exactly how a selected publication would differ from the current ACTIVE Rule Set.
   *
   * Business rules:
   * - Runs the same validation and packet assembly as publication, so a selection that would be rejected is rejected here too.
   * - Writes nothing and never changes the ACTIVE pointer; the activation guard still re-checks at publish time.
   * - Removals require acknowledgement; additions and changes do not.
   *
   * Execution flow:
   * 1. Validate and assemble the candidate packet inside a bounded transaction.
   * 2. Load the ACTIVE Rule Set's rule fingerprints (none means a first publication).
   * 3. Diff candidate against ACTIVE and report the counts and whether acknowledgement is needed.
   *
   * Failure cases:
   * - Stale, invalid, or source-invalid selections reject with the same typed problems as publication; nothing is persisted.
   *
   * Side effects:
   * - Read-only apart from row locks held for the duration of the transaction.
   */
  async preview(
    command: ActivatePreparedRulesCommand,
  ): Promise<LegalRuleActivationPreview> {
    const { catalogId, request, correlationId: cid } = command;
    return this.prisma.$transaction(async (tx) => {
      const { packet } = await this.assemble(tx, catalogId, request, cid);
      const active = await loadActiveRuleSet(tx);
      const diff = diffRuleSets(
        active?.rules ?? [],
        packetRuleFingerprints(packet.assessmentRules),
      );
      return legalRuleActivationPreviewSchema.parse({
        diff: {
          ...diff,
          baseRuleSetVersionId: active?.ruleSetVersionId ?? null,
          candidateRuleSetVersionId: null,
        },
        activeRuleSetVersionId: active?.ruleSetVersionId ?? null,
        removedCount: diff.removed,
        requiresAcknowledgement: diff.removed > 0,
      });
    }, ACTIVATION_TRANSACTION_OPTIONS);
  }
```
Import `legalRuleActivationPreviewSchema` and `type LegalRuleActivationPreview` from `@lcsp/contracts/legal-rule-catalog`.

- [ ] **Step 3: Service facade and controller route**

In `preparation-rule.service.ts` after `activate`:

```ts
  /**
   * Business purpose: Preview a selected publication's differences from the ACTIVE Rule Set without publishing.
   * Business rules: Same Admin-only access and request contract as `activate`; the handler owns validation.
   * Execution flow: 1. Build the activation command. 2. Run the handler's read-only preview.
   * Failure cases: Invalid or stale selections reject exactly as `activate` would.
   * Side effects: None; nothing is persisted and no Rule Set changes.
   */
  async previewActivation(
    catalogId: string,
    request: LegalRuleActivationRequest,
    actor: string,
    cid: string,
  ): Promise<LegalRuleActivationPreview> {
    const command = new ActivatePreparedRulesCommand(catalogId, request, actor, cid);
    const handler =
      this.activateHandler ??
      new ActivatePreparedRulesHandler(
        this.prisma,
        this.catalogs,
        this.sourceSnapshot,
        this.activation,
        this.scopeSourceAuthority,
      );
    return handler.preview(command);
  }
```
(Add `type LegalRuleActivationPreview` to the contracts import list near line 21.)

In the controller after `activatePreparedAssessmentRules`:

```ts
  /**
   * Business purpose: Let an Admin see what a selected publication would add, remove or change against the ACTIVE Rule Set before confirming.
   * Business rules:
   * - Admin only; accepts the same body as activation and applies the same validation.
   * - Read-only: never publishes or alters the ACTIVE version.
   * Execution flow:
   * 1. Validate the catalog UUID and bounded result manifest.
   * 2. Delegate to the preview in the selected-result publisher.
   * 3. Return the diff and whether acknowledgement will be required.
   * Failure cases:
   * - Invalid, stale or source-invalid selections return the shared typed problems.
   * Side effects:
   * - None.
   */
  @Post(":catalogId/assessment-rules/activation-preview")
  @HttpCode(200)
  async previewActivation(
    @Param("catalogId", uuid()) catalogId: string,
    @Body(body(C.legalRuleActivationRequestSchema))
    request: C.LegalRuleActivationRequest,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(
      await this.preparation.previewActivation(
        catalogId,
        request,
        req.rbacContext.userId,
        correlation(req),
      ),
    );
  }
```

- [ ] **Step 4: Run**

Integration spec (must actually run) + `pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json` + `activate-prepared-rules` and `preparation-rule-command-dispatch` unit specs.
Expected: PASS, parity assertion holds.

- [ ] **Step 5: Commit**

```bash
git add apps/api
git commit -m "feat(api): LCSP-999 add read-only activation preview" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Active baseline endpoint

**Files:**
- Create: `apps/api/src/modules/legal-rule-catalog/application/services/active-baseline.service.ts`
- Test: `apps/api/src/modules/legal-rule-catalog/application/services/active-baseline.service.spec.ts`
- Modify: `legal-rule-catalog.module.ts` (provider), `legal-rule-catalog.controller.ts` (route)

**Interfaces:**
- Consumes: `LegalRuleCatalogService.entries(tx, catalogId, cid)` returning `{ items }` with `id, legalRuleId, state, lastResultId, lastResultRevision, assessmentRuleCount`; `ActiveBaseline` (Task 1).
- Produces: `ActiveBaselineService.load(catalogId: string, cid: string): Promise<ActiveBaseline>`; `GET /admin/legal-rule-catalog/:catalogId/assessment-rules/active-baseline`.

Status rules (implemented below): MISSING = the legal rule is not in this catalog (matched by `legalRuleId`); CURRENT = present, state `PREPARED`, `assessmentRuleCount > 0`, and its latest result is exactly the ACTIVE manifest's `resultId`+`revision`; STALE = present but anything else (carries the catalog's latest result id/revision, possibly null).

- [ ] **Step 1: Write the failing test**

```ts
// active-baseline.service.spec.ts
import { describe, expect, it, jest } from "@jest/globals";
import {
  ACTIVE_BASELINE_ITEM_STATUSES as S,
  LEGAL_RULE_PREPARATION_STATES as P,
} from "@lcsp/contracts/legal-rule-catalog";
import { ActiveBaselineService } from "./active-baseline.service.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = (over: Record<string, unknown>) => ({
  id: uuid(1),
  legalRuleId: "LR-1",
  state: P.PREPARED,
  lastResultId: uuid(10),
  lastResultRevision: 1,
  assessmentRuleCount: 2,
  ...over,
});

function build(opts: {
  active: { id: string; selectedPreparationResults: unknown } | null;
  legalRules?: Array<{ id: string; legalRuleId: string }>;
  items?: Array<Record<string, unknown>>;
}) {
  const tx = {
    complianceRuleSetVersion: { findFirst: jest.fn(async () => opts.active) },
    legalRule: { findMany: jest.fn(async () => opts.legalRules ?? []) },
  };
  const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  const catalogs = { entries: jest.fn(async () => ({ items: opts.items ?? [] })) };
  return new ActiveBaselineService(prisma as never, catalogs as never);
}

const manifestEntry = { ruleId: uuid(99), resultId: uuid(10), revision: 1 };

describe("ActiveBaselineService", () => {
  it("returns an empty baseline when nothing is ACTIVE", async () => {
    expect(await build({ active: null }).load(uuid(5), "cid")).toEqual({
      activeRuleSetVersionId: null,
      items: [],
    });
  });

  it("returns no items when the ACTIVE Rule Set has no selected-result manifest", async () => {
    const result = await build({
      active: { id: uuid(7), selectedPreparationResults: null },
    }).load(uuid(5), "cid");
    expect(result).toEqual({ activeRuleSetVersionId: uuid(7), items: [] });
  });

  it("classifies CURRENT, STALE and MISSING by legalRuleId", async () => {
    const service = build({
      active: {
        id: uuid(7),
        selectedPreparationResults: [
          manifestEntry,
          { ruleId: uuid(98), resultId: uuid(20), revision: 1 },
          { ruleId: uuid(97), resultId: uuid(30), revision: 1 },
        ],
      },
      legalRules: [
        { id: uuid(99), legalRuleId: "LR-1" },
        { id: uuid(98), legalRuleId: "LR-2" },
        { id: uuid(97), legalRuleId: "LR-3" },
      ],
      items: [
        item({}), // LR-1: same result -> CURRENT
        item({ id: uuid(2), legalRuleId: "LR-2", lastResultId: uuid(21), lastResultRevision: 2 }), // newer revision -> STALE
      ],
    });
    const { items } = await service.load(uuid(5), "cid");
    expect(items).toEqual([
      { ruleId: uuid(1), legalRuleId: "LR-1", status: S.CURRENT, resultId: uuid(10), revision: 1 },
      { ruleId: uuid(2), legalRuleId: "LR-2", status: S.STALE, resultId: uuid(21), revision: 2 },
      { ruleId: null, legalRuleId: "LR-3", status: S.MISSING, resultId: null, revision: null },
    ]);
  });

  it("marks a rule STALE when its latest result is not selectable", async () => {
    const service = build({
      active: { id: uuid(7), selectedPreparationResults: [manifestEntry] },
      legalRules: [{ id: uuid(99), legalRuleId: "LR-1" }],
      items: [item({ state: P.STALE })],
    });
    const { items } = await service.load(uuid(5), "cid");
    expect(items[0]).toMatchObject({ status: S.STALE });
  });
});
```

- [ ] **Step 2: Run — expect FAIL; implement**

```ts
// active-baseline.service.ts
import {
  ACTIVE_BASELINE_ITEM_STATUSES as S,
  LEGAL_RULE_PREPARATION_STATES as P,
  type ActiveBaseline,
} from "@lcsp/contracts/legal-rule-catalog";
import { Injectable } from "@nestjs/common";
import { ArtifactLifecycleState } from "@prisma/client";
import { z } from "zod";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { LegalRuleCatalogService } from "./legal-rule-catalog.service.js";

const manifestSchema = z.array(
  z.looseObject({
    ruleId: z.string().min(1),
    resultId: z.string().min(1),
    revision: z.number().int().positive(),
  }),
);

@Injectable()
export class ActiveBaselineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly catalogs: LegalRuleCatalogService,
  ) {}

  /**
   * Business purpose: Let an Admin start a new publication from what the ACTIVE Rule Set already contains, so unchanged rules are not forgotten.
   *
   * Business rules:
   * - Rules are matched to this catalog by their stable legalRuleId, because the ACTIVE set may have been built from another catalog.
   * - CURRENT means this catalog's latest result for the rule is exactly the result the ACTIVE set was built from and is publishable.
   * - STALE means the rule exists here but its latest result differs or is not publishable; MISSING means the rule is not in this catalog. Neither is selected for the Admin.
   * - An ACTIVE set without a selected-result manifest (a full-source preparation) offers no baseline.
   *
   * Execution flow:
   * 1. Read the ACTIVE Rule Set and its selected-result manifest.
   * 2. Resolve each manifest rule to its legalRuleId and match it against this catalog's current entries.
   * 3. Classify each as CURRENT, STALE or MISSING.
   *
   * Failure cases:
   * - An unknown catalog rejects with the catalog NOT_FOUND problem raised by the catalog service.
   *
   * Side effects:
   * - Read-only; nothing is selected, prepared or published.
   */
  async load(catalogId: string, cid: string): Promise<ActiveBaseline> {
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.complianceRuleSetVersion.findFirst({
        where: { lifecycleState: ArtifactLifecycleState.ACTIVE },
        select: { id: true, selectedPreparationResults: true },
      });
      if (!active) return { activeRuleSetVersionId: null, items: [] };
      const manifest = manifestSchema.safeParse(active.selectedPreparationResults);
      if (!manifest.success || manifest.data.length === 0)
        return { activeRuleSetVersionId: active.id, items: [] };

      const legalRules = await tx.legalRule.findMany({
        where: { id: { in: manifest.data.map((entry) => entry.ruleId) } },
        select: { id: true, legalRuleId: true },
      });
      const legalRuleIdByRow = new Map(legalRules.map((row) => [row.id, row.legalRuleId]));
      const { items: entries } = await this.catalogs.entries(tx, catalogId, cid);
      const byLegalRuleId = new Map(entries.map((entry) => [entry.legalRuleId, entry]));

      const items: ActiveBaseline["items"] = [];
      for (const entry of manifest.data) {
        const legalRuleId = legalRuleIdByRow.get(entry.ruleId);
        if (!legalRuleId) continue;
        const current = byLegalRuleId.get(legalRuleId);
        if (!current) {
          items.push({ ruleId: null, legalRuleId, status: S.MISSING, resultId: null, revision: null });
        } else if (
          current.state === P.PREPARED &&
          current.assessmentRuleCount > 0 &&
          current.lastResultId === entry.resultId &&
          current.lastResultRevision === entry.revision
        ) {
          items.push({
            ruleId: current.id,
            legalRuleId,
            status: S.CURRENT,
            resultId: entry.resultId,
            revision: entry.revision,
          });
        } else {
          items.push({
            ruleId: current.id,
            legalRuleId,
            status: S.STALE,
            resultId: current.lastResultId ?? null,
            revision: current.lastResultRevision ?? null,
          });
        }
      }
      return {
        activeRuleSetVersionId: active.id,
        items: items.sort((a, b) => a.legalRuleId.localeCompare(b.legalRuleId)),
      };
    });
  }
}
```

Run: `pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/legal-rule-catalog/application/services/active-baseline.service.spec.ts` → PASS.

- [ ] **Step 3: Register and expose**

In `legal-rule-catalog.module.ts` add `ActiveBaselineService` to `providers` (import it). In the controller add `private readonly baseline: ActiveBaselineService` to the constructor, import it, and add before the `import` route:

```ts
  /**
   * Business purpose: Tell an Admin which results of the ACTIVE Rule Set can be carried into a new selection unchanged.
   * Business rules: Admin only; read-only; matches by stable legalRuleId so it works across catalogs.
   * Execution flow: 1. Validate the catalog UUID. 2. Resolve the baseline. 3. Return it in the envelope.
   * Failure cases: Unknown catalogs return the catalog NOT_FOUND problem.
   * Side effects: None.
   */
  @Get(":catalogId/assessment-rules/active-baseline")
  async activeBaseline(
    @Param("catalogId", uuid()) catalogId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return resultEnvelope(await this.baseline.load(catalogId, correlation(req)));
  }
```
Update any test that constructs `LegalRuleCatalogController` directly (`rg -n "new LegalRuleCatalogController"`) to pass the extra argument.

- [ ] **Step 4: Verify and commit**

Run: `pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json` and the new spec.

```bash
git add apps/api
git commit -m "feat(api): LCSP-999 add active baseline endpoint" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Rule Set diff endpoint

**Files:**
- Create: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/compliance-rule-set-diff.loader.ts`
- Create: `apps/api/src/modules/compliance-rule-set/application/queries/get-compliance-rule-set-diff/get-compliance-rule-set-diff.query.ts`
- Create: `.../get-compliance-rule-set-diff.handler.ts`
- Test: `.../compliance-rule-set-diff.loader.spec.ts`
- Modify: `compliance-rule-set.module.ts` (providers), `compliance-rule-set-admin.controller.ts` (route after `result`, line ~192)

**Interfaces:**
- Consumes: `diffRuleSets`, `loadRuleSetFingerprints` (Task 2); `ruleSetDiffSchema` (Task 1); `COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound`.
- Produces: `ComplianceRuleSetDiffLoader.load(ruleSetVersionId: string, againstRuleSetVersionId: string | null, correlationId: string): Promise<RuleSetDiff>`; `GET /admin/compliance-rule-sets/:ruleSetVersionId/diff?against=<uuid>`.

Semantics: `candidate` = the version in the path; `base` = `against` if given, else the `previousActiveRuleSetVersionId` of the candidate's activation record, else none (everything ADDED). Both must be ACTIVE or SUPERSEDED, otherwise 404 `ruleSetNotFound`.

- [ ] **Step 1: Write the failing loader test**

```ts
// compliance-rule-set-diff.loader.spec.ts
import { describe, expect, it, jest } from "@jest/globals";
import { ComplianceRuleSetDiffLoader } from "./compliance-rule-set-diff.loader.js";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const d = (c: string) => c.repeat(64);

function build(opts: {
  versions: string[];
  previous?: string | null;
  rules: Record<string, Array<{ assessmentRuleId: string; contentDigest: string; concept: string }>>;
}) {
  const tx = {
    complianceRuleSetVersion: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter((id) => opts.versions.includes(id)).map((id) => ({ id })),
      ),
    },
    complianceRuleSetActivationRecord: {
      findUnique: jest.fn(async () =>
        opts.previous === undefined ? null : { previousActiveRuleSetVersionId: opts.previous },
      ),
    },
    assessmentRule: {
      findMany: jest.fn(async ({ where }: { where: { ruleSetVersionId: string } }) =>
        opts.rules[where.ruleSetVersionId] ?? [],
      ),
    },
  };
  return new ComplianceRuleSetDiffLoader({ $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } as never);
}

describe("ComplianceRuleSetDiffLoader", () => {
  it("diffs against the previous active version by default", async () => {
    const loader = build({
      versions: [A, B],
      previous: B,
      rules: {
        [A]: [{ assessmentRuleId: "r1", contentDigest: d("1"), concept: "C1" }],
        [B]: [
          { assessmentRuleId: "r1", contentDigest: d("2"), concept: "C1" },
          { assessmentRuleId: "r2", contentDigest: d("3"), concept: "C2" },
        ],
      },
    });
    const diff = await loader.load(A, null, "cid");
    expect(diff).toMatchObject({
      baseRuleSetVersionId: B,
      candidateRuleSetVersionId: A,
      added: 0,
      removed: 1,
      changed: 1,
      overlap: 1,
    });
  });

  it("treats a version with no previous active as all added", async () => {
    const loader = build({
      versions: [A],
      previous: null,
      rules: { [A]: [{ assessmentRuleId: "r1", contentDigest: d("1"), concept: "C1" }] },
    });
    expect(await loader.load(A, null, "cid")).toMatchObject({
      baseRuleSetVersionId: null,
      added: 1,
    });
  });

  it("rejects an unknown or non-readable version with a 404 problem", async () => {
    const loader = build({ versions: [], rules: {} });
    await expect(loader.load(A, null, "cid")).rejects.toMatchObject({ status: 404 });
  });
});
```

- [ ] **Step 2: Run — expect FAIL; implement**

```ts
// compliance-rule-set-diff.loader.ts
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  ruleSetDiffSchema,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import { ArtifactLifecycleState } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { diffRuleSets } from "../../domain/rule-set-diff.js";
import { loadRuleSetFingerprints } from "./rule-set-fingerprints.js";

@Injectable()
export class ComplianceRuleSetDiffLoader {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Show an Admin how one stored Rule Set differs from another, by default the version it replaced.
   *
   * Business rules:
   * - Only ACTIVE or SUPERSEDED versions are comparable; they remain readable history.
   * - Without an explicit comparison target the base is the version recorded as previously active at activation; a first version has no base and everything is ADDED.
   * - Rules are matched by assessmentRuleId and compared by content digest.
   *
   * Execution flow:
   * 1. Verify the candidate (and any explicit base) is a readable Rule Set version.
   * 2. Resolve the base from the request or the activation record.
   * 3. Load both rule fingerprint lists and diff them.
   *
   * Failure cases:
   * - An unknown, building or invalid version rejects with COMPLIANCE_RULE_SET_NOT_FOUND (404).
   *
   * Side effects:
   * - Read-only.
   */
  async load(
    ruleSetVersionId: string,
    againstRuleSetVersionId: string | null,
    correlationId: string,
  ): Promise<RuleSetDiff> {
    return this.prisma.$transaction(async (tx) => {
      const wanted = [ruleSetVersionId, ...(againstRuleSetVersionId ? [againstRuleSetVersionId] : [])];
      const readable = await tx.complianceRuleSetVersion.findMany({
        where: {
          id: { in: wanted },
          lifecycleState: {
            in: [ArtifactLifecycleState.ACTIVE, ArtifactLifecycleState.SUPERSEDED],
          },
        },
        select: { id: true },
      });
      if (readable.length !== new Set(wanted).size)
        throw problemException(COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound, correlationId, {
          status: HttpStatus.NOT_FOUND,
        });
      const baseId =
        againstRuleSetVersionId ??
        (
          await tx.complianceRuleSetActivationRecord.findUnique({
            where: { ruleSetVersionId },
            select: { previousActiveRuleSetVersionId: true },
          })
        )?.previousActiveRuleSetVersionId ??
        null;
      const candidate = await loadRuleSetFingerprints(tx, ruleSetVersionId);
      const base = baseId ? await loadRuleSetFingerprints(tx, baseId) : [];
      return ruleSetDiffSchema.parse({
        ...diffRuleSets(base, candidate),
        baseRuleSetVersionId: baseId,
        candidateRuleSetVersionId: ruleSetVersionId,
      });
    });
  }
}
```

Query and handler (follow `get-compliance-rule-set-version`):

```ts
// get-compliance-rule-set-diff.query.ts
import { Query } from "@nestjs/cqrs";
import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";
export class GetComplianceRuleSetDiffQuery extends Query<RuleSetDiff> {
  constructor(
    readonly ruleSetVersionId: string,
    readonly againstRuleSetVersionId: string | null,
    readonly correlationId: string,
  ) {
    super();
  }
}
```
```ts
// get-compliance-rule-set-diff.handler.ts
import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { ComplianceRuleSetDiffLoader } from "../../../infrastructure/persistence/compliance-rule-set-diff.loader.js";
import { GetComplianceRuleSetDiffQuery } from "./get-compliance-rule-set-diff.query.js";

/** Reads one stored Rule Set's differences from the version it replaced (or an explicit one). */
@QueryHandler(GetComplianceRuleSetDiffQuery)
export class GetComplianceRuleSetDiffHandler implements IQueryHandler<GetComplianceRuleSetDiffQuery> {
  constructor(private readonly diffs: ComplianceRuleSetDiffLoader) {}
  execute(query: GetComplianceRuleSetDiffQuery) {
    return this.diffs.load(query.ruleSetVersionId, query.againstRuleSetVersionId, query.correlationId);
  }
}
```

- [ ] **Step 3: Register and expose**

Add `GetComplianceRuleSetDiffHandler` and `ComplianceRuleSetDiffLoader` to `compliance-rule-set.module.ts` `providers`. In the admin controller add (needs `z` from `zod` import) after `result`:

```ts
  /**
   * Business purpose: Show how a stored Rule Set differs from the version it replaced, or from an explicitly chosen version.
   * Business rules: Admin only; both versions must be ACTIVE or SUPERSEDED history; rules match by assessmentRuleId and compare by content digest.
   * Execution flow: 1. Validate the version UUID and optional `against` UUID. 2. Dispatch the diff query. 3. Return the envelope.
   * Failure cases: Unknown or non-readable versions return 404 COMPLIANCE_RULE_SET_NOT_FOUND; a malformed `against` is rejected by validation.
   * Side effects: Read-only.
   */
  @Get(":ruleSetVersionId/diff")
  diff(
    @Param("ruleSetVersionId", new ParseUUIDPipe()) ruleSetVersionId: string,
    @Query("against", new ParseUUIDPipe({ optional: true })) against: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.queries
      .execute(
        new GetComplianceRuleSetDiffQuery(
          ruleSetVersionId,
          against ?? null,
          req.correlationId || randomUUID(),
        ),
      )
      .then(resultEnvelope);
  }
```
Import `GetComplianceRuleSetDiffQuery` at the top.

- [ ] **Step 4: Verify and commit**

Run the loader spec and `pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json`. Expected: PASS.

```bash
git add apps/api
git commit -m "feat(api): LCSP-999 add rule set diff endpoint" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Web data layer (BFF, query hooks, i18n, error mapping)

**Files:**
- Modify: `apps/web/src/lib/server/legal-rule-catalog-proxy.ts` (two routes in `routes`)
- Create: `apps/web/src/app/api/admin/compliance-rule-sets/[ruleSetVersionId]/diff/route.ts`
- Create: `apps/web/src/lib/api/rule-set-diff-queries.ts`
- Modify: `packages/i18n/src/locales/en/pages.ts` and `.../vi/pages.ts` (`complianceRuleSets.diff.*`)
- Modify: `apps/web/src/features/admin/utils/legal-rule-formatter.ts` (error code → message)
- Test: `apps/web/tests/rule-set-diff-bff.test.ts`

**Interfaces:**
- Consumes: contracts from Task 1.
- Produces: `useRuleSetDiff(ruleSetVersionId: string, enabled?: boolean)`, `useLegalRuleActivationPreview(catalogId: string, request: C.LegalRuleActivationRequest | null)` (a `useQuery`), `useActiveBaseline(catalogId: string)` (a `useMutation` triggered by the button); i18n keys listed below.

- [ ] **Step 1: Add the two catalog proxy routes**

In `legal-rule-catalog-proxy.ts` `routes` array:

```ts
  {
    method: "GET",
    pattern: /^[^/]+\/assessment-rules\/active-baseline$/,
    response: C.activeBaselineSchema,
  },
  {
    // Read-only: reuses the activation body but never publishes.
    method: "POST",
    pattern: /^[^/]+\/assessment-rules\/activation-preview$/,
    request: C.legalRuleActivationRequestSchema,
    response: C.legalRuleActivationPreviewSchema,
  },
```

- [ ] **Step 2: Add the diff BFF route**

```ts
// apps/web/src/app/api/admin/compliance-rule-sets/[ruleSetVersionId]/diff/route.ts
import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  ruleSetDiffSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { requireSessionToken } from "@/lib/server/session-token";
import { problemJson } from "@/lib/server/problem-json";
import { upstreamRequest, validatedUpstreamJson } from "@/lib/server/upstream-request";

/**
 * Business purpose: Forward an Admin's Rule Set comparison read through the authenticated BFF boundary.
 *
 * Business rules:
 * - An Admin session is required; only UUID identifiers are forwarded and the backend owns comparability.
 *
 * Execution flow:
 * 1. Authenticate and validate the path UUID and optional `against` UUID.
 * 2. Forward GET `/admin/compliance-rule-sets/:id/diff` and validate the response contract.
 *
 * Failure cases:
 * - Malformed identifiers return 422 `COMPLIANCE_RULE_SET_NOT_FOUND`-class problems before reaching the backend; upstream failures propagate through the shared envelope.
 *
 * Side effects:
 * - One upstream read; no local state.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ ruleSetVersionId: string }> },
) {
  const session = requireSessionToken(request);
  if (!session.ok) return session.response;
  const { ruleSetVersionId } = await context.params;
  const id = z.uuid().safeParse(ruleSetVersionId);
  const againstRaw = request.nextUrl.searchParams.get("against");
  const against = againstRaw === null ? null : z.uuid().safeParse(againstRaw);
  if (!id.success || (against && !against.success))
    return problemJson(COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound, { status: 404 });
  const search = against?.success ? `?against=${against.data}` : "";
  return validatedUpstreamJson(
    await upstreamRequest(`/admin/compliance-rule-sets/${id.data}/diff${search}`, {
      method: "GET",
      bearerToken: session.token,
    }),
    (data) => {
      const parsed = ruleSetDiffSchema.safeParse(data);
      return parsed.success ? parsed.data : null;
    },
  );
}
```
(Check how the sibling `[ruleSetVersionId]/route.ts` GET calls `upstreamRequest`; match its option shape if `bearerToken`/`method` differ.)

- [ ] **Step 3: Write the BFF test**

Look at an existing BFF test for the module-mock pattern (`apps/web/tests/admin-capacity-bff.test.ts`) and copy its setup. Test: the proxy table accepts `POST .../activation-preview` with a valid body and `GET .../active-baseline`, and rejects a preview body that has `acknowledgeRemovals: "yes"` with 422 `LEGAL_RULE_CATALOG_REQUEST_INVALID`; the diff route returns 404 for a non-UUID `against`. Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/rule-set-diff-bff.test.ts` (or the `--experimental-test-module-mocks` form from `test:web:run` if the copied pattern needs module mocks). Expected after Steps 1-2: PASS.

- [ ] **Step 4: Query hooks**

```ts
// apps/web/src/lib/api/rule-set-diff-queries.ts
"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ruleSetDiffSchema } from "@lcsp/contracts/compliance-rule-set";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import { apiValidated } from "./api-request";
import { legalRuleCatalogKey } from "./legal-rule-catalog-queries";

const catalogRoot = "/api/admin/legal-rule-catalog";

/**
 * Business purpose: Read how one stored Rule Set differs from the version it replaced.
 * Business rules: The server decides what the previous version is; the browser only names the Rule Set.
 * Execution flow: 1. Request the validated diff under a Rule Set-specific key.
 * Failure cases: Missing/unreadable versions and contract violations remain query errors.
 * Side effects: Read-only request and cache subscription.
 */
export function useRuleSetDiff(ruleSetVersionId: string, enabled = true) {
  return useQuery({
    queryKey: ["admin", "compliance-rule-sets", ruleSetVersionId, "diff"],
    enabled: enabled && Boolean(ruleSetVersionId),
    queryFn: () =>
      apiValidated(
        `/api/admin/compliance-rule-sets/${encodeURIComponent(ruleSetVersionId)}/diff`,
        ruleSetDiffSchema,
      ),
  });
}

/**
 * Business purpose: Preview, before confirmation, what a selected publication would add, remove or change versus the ACTIVE Rule Set.
 * Business rules: Read-only POST with the exact activation body; keyed by the pinned revision and results so it refetches only when the pinned snapshot changes.
 * Execution flow: 1. When a request exists, POST it to the preview route. 2. Validate the result.
 * Failure cases: Stale or invalid selections and contract violations remain query errors; no retry, the Admin reopens the review.
 * Side effects: One read-only request; nothing is published.
 */
export function useLegalRuleActivationPreview(
  catalogId: string,
  request: C.LegalRuleActivationRequest | null,
) {
  return useQuery({
    // Keyed by the pinned content (revision + exact results), not by the idempotency key, because the
    // preview ignores the key and the workflow only creates its publish key at confirmation time.
    queryKey: [
      ...legalRuleCatalogKey,
      "activation-preview",
      catalogId,
      request ? JSON.stringify([request.expectedRevision, request.results]) : null,
    ],
    enabled: request !== null,
    retry: false,
    staleTime: 0,
    queryFn: () =>
      apiValidated(
        `${catalogRoot}/${encodeURIComponent(catalogId)}/assessment-rules/activation-preview`,
        C.legalRuleActivationPreviewSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
      ),
  });
}

/**
 * Business purpose: Load which results of the ACTIVE Rule Set can seed a new selection.
 * Business rules: Triggered explicitly by the Admin; the server matches rules by stable legalRuleId.
 * Execution flow: 1. GET the baseline when mutated. 2. Validate it.
 * Failure cases: Authorization, missing catalog and contract errors reject the mutation.
 * Side effects: One read-only request; no selection is made here.
 */
export function useActiveBaseline(catalogId: string) {
  return useMutation({
    mutationFn: () =>
      apiValidated(
        `${catalogRoot}/${encodeURIComponent(catalogId)}/assessment-rules/active-baseline`,
        C.activeBaselineSchema,
      ),
  });
}
```

- [ ] **Step 5: i18n keys (en and vi)**

Under `complianceRuleSets` in both `pages.ts` files add a `diff` object with these keys (en text shown; write natural Vietnamese for vi, same keys): `title: "Changes from the previous version"`, `compareAction: "Compare with previous version"`, `baseLabel: "Compared with"`, `noBase: "No earlier version — every rule is new"`, `added: "Added"`, `removed: "Removed"`, `changed: "Changed"`, `unchanged: "Unchanged"`, `filterAll: "All changes"`, `empty: "No differences"`, `zeroOverlapNote: "These versions share no rule identifiers, so every rule appears as added or removed. They were probably built from different catalogs."`, `loading: "Loading comparison…"`, `error: "The comparison could not be loaded."`, `kind: { ADDED: "Added", REMOVED: "Removed", CHANGED: "Changed" }`, `previewLoading: "Checking against the current ACTIVE Rule Set…"`, `previewError: "The change preview could not be loaded. Reopen the review to try again."`, `removalTitle: "This publication removes rules"`, `removalDescription: "{count} Assessment Rules in the current ACTIVE Rule Set are not part of this publication and will no longer apply to new assessments."`, `acknowledgeLabel: "I understand these rules will be removed"`, `baselineAction: "Start from current ACTIVE rules"`, `baselineApplied: "{selected} rules selected from the ACTIVE Rule Set. {skipped} need review or preparation."`, `baselineUnavailable: "The current ACTIVE Rule Set has no selected-result history to start from."`, `removalRejected: "Confirm that you accept the removed rules, then try again."`.

- [ ] **Step 6: Error mapping**

In `legal-rule-formatter.ts`, find where `LEGAL_RULE_CATALOG_ERRORS.SCOPE_REVIEW_REQUIRED` is mapped to a message key and add `LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED` → `pages.complianceRuleSets.diff.removalRejected` in the same style.

- [ ] **Step 7: Verify and commit**

Run: `pnpm exec tsc -b` (or `pnpm run typecheck`) and the BFF test.

```bash
git add apps/web packages/i18n
git commit -m "feat(web): LCSP-999 add rule set diff BFF routes, query hooks and copy" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Presentational components and pure decision functions (web)

**Files:**
- Create: `apps/web/src/features/admin/config/rule-set-diff.ts`
- Create: `apps/web/src/features/admin/types/rule-set-diff.ts`
- Create: `apps/web/src/features/admin/utils/rule-set-diff-state.ts`
- Create: `apps/web/src/features/admin/components/molecules/rule-set-diff-summary.tsx`
- Create: `apps/web/src/features/admin/components/molecules/rule-set-diff-rule-row.tsx`
- Create: `apps/web/src/features/admin/components/organisms/rule-set-diff-panel.tsx`
- Create: `apps/web/src/features/admin/components/organisms/activation-removal-warning.tsx`
- Test: `apps/web/tests/rule-set-diff-state.test.ts`, `apps/web/tests/rule-set-diff-ui.test.tsx`

**Interfaces:**
- Produces:
  - `resolveActivationConfirmGate(input: { previewStatus: "pending" | "success" | "error"; requiresAcknowledgement: boolean; acknowledged: boolean }): { canConfirm: boolean }`
  - `resolveBaselineSelection(baseline: ActiveBaseline): { selected: Array<{ ruleId: string; resultId: string; revision: number }>; skippedCount: number }`
  - `filterDiffEntries(entries: RuleSetDiff["entries"], filter: DiffFilter): RuleSetDiff["entries"]`
  - `DIFF_FILTERS = { ALL: "ALL", ADDED, REMOVED, CHANGED }` (config)
  - `<RuleSetDiffSummary counts />`, `<RuleSetDiffRuleRow entry />`, `<RuleSetDiffPanel diff />`, `<ActivationRemovalWarning preview acknowledged onAcknowledgedChange />`

- [ ] **Step 1: Failing tests for the pure functions**

```ts
// apps/web/tests/rule-set-diff-state.test.ts
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ACTIVE_BASELINE_ITEM_STATUSES as S } from "@lcsp/contracts/legal-rule-catalog";
import { RULE_SET_DIFF_CHANGE_KINDS as K } from "@lcsp/contracts/compliance-rule-set";
import { DIFF_FILTERS } from "../src/features/admin/config/rule-set-diff";
import {
  filterDiffEntries,
  resolveActivationConfirmGate,
  resolveBaselineSelection,
} from "../src/features/admin/utils/rule-set-diff-state";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("resolveActivationConfirmGate", () => {
  it("blocks while the preview is pending or failed", () => {
    for (const previewStatus of ["pending", "error"] as const)
      assert.equal(
        resolveActivationConfirmGate({ previewStatus, requiresAcknowledgement: false, acknowledged: false }).canConfirm,
        false,
      );
  });
  it("requires acknowledgement only when rules would be removed", () => {
    const base = { previewStatus: "success" as const };
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: false, acknowledged: false }).canConfirm, true);
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: true, acknowledged: false }).canConfirm, false);
    assert.equal(resolveActivationConfirmGate({ ...base, requiresAcknowledgement: true, acknowledged: true }).canConfirm, true);
  });
});

describe("resolveBaselineSelection", () => {
  it("selects only CURRENT items and counts the rest as skipped", () => {
    const result = resolveBaselineSelection({
      activeRuleSetVersionId: uuid(1),
      items: [
        { ruleId: uuid(2), legalRuleId: "A", status: S.CURRENT, resultId: uuid(3), revision: 2 },
        { ruleId: uuid(4), legalRuleId: "B", status: S.STALE, resultId: uuid(5), revision: 3 },
        { ruleId: null, legalRuleId: "C", status: S.MISSING, resultId: null, revision: null },
      ],
    });
    assert.deepEqual(result, {
      selected: [{ ruleId: uuid(2), resultId: uuid(3), revision: 2 }],
      skippedCount: 2,
    });
  });
});

describe("filterDiffEntries", () => {
  const entries = [
    { assessmentRuleId: "a", concept: "A", kind: K.ADDED, baseDigest: null, candidateDigest: "x".repeat(64) },
    { assessmentRuleId: "b", concept: "B", kind: K.REMOVED, baseDigest: "y".repeat(64), candidateDigest: null },
  ];
  it("returns everything for ALL and one kind otherwise", () => {
    assert.equal(filterDiffEntries(entries, DIFF_FILTERS.ALL).length, 2);
    assert.deepEqual(filterDiffEntries(entries, DIFF_FILTERS.REMOVED).map((e) => e.assessmentRuleId), ["b"]);
  });
});
```
Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/rule-set-diff-state.test.ts` → FAIL (modules missing).

- [ ] **Step 2: Implement config, types and utils**

```ts
// config/rule-set-diff.ts
import { RULE_SET_DIFF_CHANGE_KINDS } from "@lcsp/contracts/compliance-rule-set";

export const DIFF_FILTERS = {
  ALL: "ALL",
  ADDED: RULE_SET_DIFF_CHANGE_KINDS.ADDED,
  REMOVED: RULE_SET_DIFF_CHANGE_KINDS.REMOVED,
  CHANGED: RULE_SET_DIFF_CHANGE_KINDS.CHANGED,
} as const;
export type DiffFilter = (typeof DIFF_FILTERS)[keyof typeof DIFF_FILTERS];

export const DIFF_PREVIEW_STATUSES = {
  PENDING: "pending",
  SUCCESS: "success",
  ERROR: "error",
} as const;
export type DiffPreviewStatus =
  (typeof DIFF_PREVIEW_STATUSES)[keyof typeof DIFF_PREVIEW_STATUSES];

/** Visual tone per change kind; maps onto the shared StatusBadge tones. */
export const DIFF_KIND_TONES = {
  [RULE_SET_DIFF_CHANGE_KINDS.ADDED]: "success",
  [RULE_SET_DIFF_CHANGE_KINDS.REMOVED]: "danger",
  [RULE_SET_DIFF_CHANGE_KINDS.CHANGED]: "warning",
} as const;
```
(Check `STATUS_BADGE_TONES` in `@/components/atoms/status-badge` for the exact tone names and use its constants instead of raw strings in `DIFF_KIND_TONES`.)

```ts
// types/rule-set-diff.ts
import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";
import type { LegalRuleActivationPreview } from "@lcsp/contracts/legal-rule-catalog";

export interface RuleSetDiffSummaryProps {
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}
export interface RuleSetDiffRuleRowProps {
  entry: RuleSetDiff["entries"][number];
}
export interface RuleSetDiffPanelProps {
  diff: RuleSetDiff;
}
export interface ActivationRemovalWarningProps {
  preview: LegalRuleActivationPreview;
  acknowledged: boolean;
  onAcknowledgedChange: (acknowledged: boolean) => void;
}
```

```ts
// utils/rule-set-diff-state.ts
import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";
import {
  ACTIVE_BASELINE_ITEM_STATUSES,
  type ActiveBaseline,
} from "@lcsp/contracts/legal-rule-catalog";
import {
  DIFF_FILTERS,
  DIFF_PREVIEW_STATUSES,
  type DiffFilter,
  type DiffPreviewStatus,
} from "../config/rule-set-diff";

/**
 * Business purpose: Decide whether the Admin may confirm a publication given what the server's change preview found.
 *
 * Business rules:
 * - Confirmation is blocked until the preview has loaded: publishing blind to removals is exactly the risk this guards.
 * - When the preview reports removals, the Admin must have ticked the acknowledgement.
 * - The server re-enforces the same rule; this only keeps the UI from offering a doomed action.
 *
 * Execution flow:
 * 1. Block while the preview is pending or failed.
 * 2. Otherwise allow unless acknowledgement is required and missing.
 *
 * Failure cases:
 * - A failed preview keeps Confirm disabled; the Admin reopens the review to retry.
 *
 * Side effects:
 * - Pure decision; no state or network access.
 */
export function resolveActivationConfirmGate(input: {
  previewStatus: DiffPreviewStatus;
  requiresAcknowledgement: boolean;
  acknowledged: boolean;
}): { canConfirm: boolean } {
  if (input.previewStatus !== DIFF_PREVIEW_STATUSES.SUCCESS)
    return { canConfirm: false };
  return { canConfirm: !input.requiresAcknowledgement || input.acknowledged };
}

/**
 * Business purpose: Turn the ACTIVE Rule Set baseline into a starting selection, carrying over only results that are still valid unchanged.
 *
 * Business rules:
 * - Only CURRENT items are selected; STALE and MISSING rules need an Admin decision and are counted as skipped.
 * - Selecting never publishes anything; the Admin still reviews and confirms.
 *
 * Execution flow:
 * 1. Keep CURRENT items that carry a rule id, result id and revision.
 * 2. Count every other item as skipped.
 *
 * Failure cases:
 * - An empty baseline yields no selection and zero skipped.
 *
 * Side effects:
 * - Pure; returns data only.
 */
export function resolveBaselineSelection(baseline: ActiveBaseline): {
  selected: Array<{ ruleId: string; resultId: string; revision: number }>;
  skippedCount: number;
} {
  const selected: Array<{ ruleId: string; resultId: string; revision: number }> = [];
  for (const item of baseline.items) {
    if (
      item.status === ACTIVE_BASELINE_ITEM_STATUSES.CURRENT &&
      item.ruleId &&
      item.resultId &&
      item.revision
    )
      selected.push({ ruleId: item.ruleId, resultId: item.resultId, revision: item.revision });
  }
  return { selected, skippedCount: baseline.items.length - selected.length };
}

/**
 * Business purpose: Let an Admin focus the comparison on added, removed or changed rules.
 * Business rules: ALL shows every difference; otherwise only the chosen kind.
 * Execution flow: 1. Return all entries for ALL. 2. Otherwise filter by kind.
 * Failure cases: None; an empty result is a valid view.
 * Side effects: Pure; returns a new array.
 */
export function filterDiffEntries(
  entries: RuleSetDiff["entries"],
  filter: DiffFilter,
): RuleSetDiff["entries"] {
  return filter === DIFF_FILTERS.ALL
    ? entries
    : entries.filter((entry) => entry.kind === filter);
}
```
Run the test → PASS.

- [ ] **Step 3: Failing component test**

Create `apps/web/tests/rule-set-diff-ui.test.tsx` using the JSDOM + `act` + `createRoot` scaffold from `apps/web/tests/admin-compliance-rule-sets-ui.test.tsx` (lines 1-45), with `await import(...)` for the components. Cases:
1. `ActivationRemovalWarning` with `preview.removedCount = 3`: shows the removal title text resolved from `pages.complianceRuleSets.diff.removalTitle`, contains the count `3`, a checkbox `data-testid="activation-ack-removals"` starts unchecked; clicking it calls `onAcknowledgedChange(true)`.
2. `RuleSetDiffPanel` with one ADDED and one REMOVED entry shows both concepts; clicking the REMOVED filter (`data-testid="diff-filter-REMOVED"`) hides the ADDED row.
3. `RuleSetDiffPanel` with `overlap: 0` and entries shows the zero-overlap note (`data-testid="diff-zero-overlap"`); with `overlap > 0` it does not.
Run: `pnpm exec tsx --tsconfig apps/web/tsconfig.test.json --test apps/web/tests/rule-set-diff-ui.test.tsx` → FAIL.

- [ ] **Step 4: Implement the components**

Follow the style of `compliance-rule-set-history-table.tsx` (client component, `resolveAppMessage(key as MessageKey)` for copy, shared `StatusBadge`, `Alert`, `Checkbox`, `Label`, `Button`):

- `rule-set-diff-summary.tsx`: four labelled counts (`diff.added/removed/changed/unchanged`) in a responsive flex row.
- `rule-set-diff-rule-row.tsx`: `StatusBadge` with `DIFF_KIND_TONES[entry.kind]` and `diff.kind.<KIND>`, concept text, and the `assessmentRuleId` in muted small text. No digests shown.
- `rule-set-diff-panel.tsx`: `useState<DiffFilter>(DIFF_FILTERS.ALL)`; renders `RuleSetDiffSummary`, filter buttons (`data-testid={`diff-filter-${filter}`}`), the zero-overlap `Alert` (`data-testid="diff-zero-overlap"`) when `diff.overlap === 0 && diff.entries.length > 0 && diff.baseRuleSetVersionId !== null`, a `noBase` note when `baseRuleSetVersionId === null`, the filtered rows (`<ul>` of `RuleSetDiffRuleRow`), and the `empty` message when there are none. Document with the five-heading JSDoc.
- `activation-removal-warning.tsx`: destructive `Alert` with `removalTitle` and `removalDescription` (replace `{count}` with `preview.removedCount`), a short list of the first removed rules (up to 10 `entries` with `kind === REMOVED`, plus "and N more" via an existing plural-safe key if present, otherwise omit), and a `Checkbox` + `Label` (`acknowledgeLabel`, `data-testid="activation-ack-removals"`) wired to `acknowledged`/`onAcknowledgedChange`. Render nothing when `!preview.requiresAcknowledgement`.

Use only built-in Tailwind utilities.

- [ ] **Step 5: Run and commit**

Run both new web tests, `rg -- '-\[' apps/web/src/features/admin/components/molecules/rule-set-diff-*.tsx apps/web/src/features/admin/components/organisms/{rule-set-diff-panel,activation-removal-warning}.tsx` (expect no output), and `pnpm run typecheck`.

```bash
git add apps/web
git commit -m "feat(web): LCSP-999 add rule set diff and activation removal warning components" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Guard the two web activation flows

**Files:**
- Modify: `apps/web/src/features/admin/components/organisms/assessment-rule-import-panel.tsx` (confirm step ~lines 843-872, 929-943; `confirmImportedActivation` ~423)
- Modify: `apps/web/src/features/admin/components/organisms/legal-rule-catalog-workflow.tsx` (activation snapshot ~397-472 and its confirm dialog)
- Test: `apps/web/tests/rule-set-diff-ui.test.tsx` (extend) or the existing `m19-ui-invariants.test.tsx` if it already renders these flows

**Interfaces:**
- Consumes: `useLegalRuleActivationPreview`, `resolveActivationConfirmGate`, `DIFF_PREVIEW_STATUSES`, `ActivationRemovalWarning`, `RuleSetDiffSummary`.

Both flows currently call `activate.mutateAsync({ expectedRevision, idempotencyKey, results })`. Without this task they would start returning 422 whenever the Admin drops rules.

- [ ] **Step 1: Failing test**

Add a test that renders the confirm step with a mocked preview (follow how `m19-ui-invariants.test.tsx` mocks hooks; if the existing tests mock `@/lib/api/legal-rule-catalog-queries` with `--experimental-test-module-mocks`, add the new hook module to the same mock). Assert, for each flow: (a) while the preview is pending the Confirm button is disabled; (b) with `requiresAcknowledgement: true` it stays disabled until the checkbox is ticked; (c) confirming sends `acknowledgeRemovals: true` in the activate request; (d) with `requiresAcknowledgement: false` Confirm is enabled immediately and the request has no `acknowledgeRemovals` key. Run the test → FAIL.

- [ ] **Step 2: Implement in the import panel**

Inside the component:

```tsx
const [acknowledgedRemovals, setAcknowledgedRemovals] = useState(false);
const previewRequest = activationSnapshot
  ? {
      expectedRevision: activationSnapshot.committedCatalogRevision,
      idempotencyKey: activationSnapshot.idempotencyKey,
      results: activationSnapshot.resultsManifest,
    }
  : null;
const preview = useLegalRuleActivationPreview(catalogId, previewRequest);
const gate = resolveActivationConfirmGate({
  previewStatus: preview.isError
    ? DIFF_PREVIEW_STATUSES.ERROR
    : preview.data
      ? DIFF_PREVIEW_STATUSES.SUCCESS
      : DIFF_PREVIEW_STATUSES.PENDING,
  requiresAcknowledgement: preview.data?.requiresAcknowledgement ?? false,
  acknowledged: acknowledgedRemovals,
});
```
- Reset `acknowledgedRemovals` to `false` wherever `setActivationSnapshot(...)` is called (open review, reset, success) so an old tick never carries to a new snapshot.
- In `confirmImportedActivation`, guard with `if (!activationSnapshot || isActivationStale || !gate.canConfirm) return;` and send `...(acknowledgedRemovals && preview.data?.requiresAcknowledgement ? { acknowledgeRemovals: true } : {})` in the mutation payload.
- In the confirm block (line ~843) render, after the existing counts: while `preview.isPending` the `diff.previewLoading` text; on `preview.isError` an `Alert` with `diff.previewError`; on success `<RuleSetDiffSummary {...preview.data.diff} />` and `<ActivationRemovalWarning preview={preview.data} acknowledged={acknowledgedRemovals} onAcknowledgedChange={setAcknowledgedRemovals} />`.
- Add `!gate.canConfirm` to the Confirm button's `disabled` expression (line ~932).
- Server rejections for the guard code reach the user through the existing `activate.isError` alert; the error mapping from Task 8 provides the message.

- [ ] **Step 3: Implement in the catalog workflow**

Apply the same pattern to `legal-rule-catalog-workflow.tsx`. This flow's `WorkflowActivationSnapshot` has `catalogId`, `expectedRevision`, `activeRuleSetVersionId` and `items` but **no idempotency key** (the publish key is created lazily in `confirmActivation` via `activationSubmissionKey.current`). The preview ignores the key, so give it its own throwaway one:

```tsx
const [acknowledgedRemovals, setAcknowledgedRemovals] = useState(false);
const previewKey = useMemo(() => crypto.randomUUID(), [workflowActivationSnapshot]);
const previewRequest = workflowActivationSnapshot
  ? {
      expectedRevision: workflowActivationSnapshot.expectedRevision,
      idempotencyKey: previewKey,
      results: workflowActivationSnapshot.items,
    }
  : null;
const preview = useLegalRuleActivationPreview(catalogId, previewRequest);
const gate = resolveActivationConfirmGate({ /* same mapping as the import panel */ });
```
Then: call `setAcknowledgedRemovals(false)` in `openActivationReview` and wherever the confirmation closes or succeeds; render `RuleSetDiffSummary` and `ActivationRemovalWarning` in the confirmation dialog; disable the confirm button with `!gate.canConfirm`; in `confirmActivation` add `!gate.canConfirm` to the early-return guard and spread `...(acknowledgedRemovals && preview.data?.requiresAcknowledgement ? { acknowledgeRemovals: true } : {})` into the `activate.mutateAsync` payload. Keep the existing `workflowActivationDrifted` check and idempotency-key behaviour exactly as they are. Add `useMemo` to the file's React imports if absent.

- [ ] **Step 4: Run and commit**

Run the extended web tests, `pnpm run typecheck`, and `rg -- '-\[' ` on the two changed files (only pre-existing matches allowed).

```bash
git add apps/web
git commit -m "feat(web): LCSP-999 show change preview and require removal acknowledgement before activation" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 11: "Start from current ACTIVE rules" button

**Files:**
- Modify: `apps/web/src/features/admin/components/organisms/legal-rule-catalog-workflow.tsx` (activation-selection toolbar; `toggleActivationRule` ~220 and `selectAllActivationRules` ~257 show how `activationSelection` is a `Map` and `activationRevision` is set)
- Test: `apps/web/tests/rule-set-diff-ui.test.tsx` (extend)

**Interfaces:**
- Consumes: `useActiveBaseline`, `resolveBaselineSelection` (Task 9).

Scope decision: the button lives only in the catalog workflow's activation-selection mode, where the Admin picks results from the catalog. The import panel selects from just-imported results, where a baseline has no meaning.

- [ ] **Step 1: Failing test**

With the baseline mutation mocked to return one CURRENT and one STALE item, clicking the button (`data-testid="activation-start-from-active"`) leaves exactly the CURRENT rule in the activation selection and shows the `baselineApplied` message with `selected=1`, `skipped=1`. With an empty baseline it shows `baselineUnavailable` and changes nothing. Run → FAIL.

- [ ] **Step 2: Implement**

```tsx
const baseline = useActiveBaseline(catalogId);
const [baselineNotice, setBaselineNotice] = useState<
  { selected: number; skipped: number } | "unavailable" | null
>(null);

/**
 * Business purpose: Seed the activation selection with the rules the ACTIVE Rule Set already contains, so unchanged rules are not forgotten when publishing a new version.
 * Business rules: Only CURRENT results are selected; STALE and MISSING rules are left for an explicit Admin decision; nothing is published.
 * Execution flow: 1. Load the baseline. 2. Resolve the selectable items. 3. Replace the activation selection with them at the displayed catalog revision.
 * Failure cases: An empty baseline shows an unavailable notice and keeps the current selection; request failures leave the selection untouched.
 * Side effects: Replaces local activation selection state only.
 */
async function startFromActive() {
  if (!rules.data) return;
  const expectedRevision = rules.data.catalogRevision;
  const result = await baseline.mutateAsync().catch(() => null);
  if (!result) return;
  const { selected } = resolveBaselineSelection(result);
  if (selected.length === 0) {
    setBaselineNotice("unavailable");
    return;
  }
  // `activationCandidates` collects every prepared result of the catalog at the displayed revision
  // (the same read `selectAllActivationRules` uses), keyed by LegalRule id.
  const candidates = await activationCandidates
    .mutateAsync({ filters: { search: "" }, expectedRevision })
    .catch(() => null);
  if (!candidates) return;
  const next = new Map<string, LegalRuleListItem>();
  for (const item of selected) {
    const candidate = candidates.get(item.ruleId);
    // Keep only rules whose latest prepared result is still exactly the one the ACTIVE set was built from.
    if (
      candidate &&
      candidate.lastResultId === item.resultId &&
      candidate.lastResultRevision === item.revision
    )
      next.set(item.ruleId, candidate);
  }
  if (next.size === 0) {
    setBaselineNotice("unavailable");
    return;
  }
  setActivationSelection(next);
  setActivationRevision(expectedRevision);
  setActivationSuccess(null);
  activationSubmissionKey.current = "";
  setBaselineNotice({
    selected: next.size,
    skipped: result.items.length - next.size,
  });
}
```
Render the button in the activation toolbar (only when `selectingForActivation`) using `diff.baselineAction`, and render the notice using `diff.baselineApplied` (replace `{selected}`/`{skipped}`) or `diff.baselineUnavailable`. Clear `baselineNotice` wherever the activation selection is reset (`setActivationSelection(new Map())` calls).

- [ ] **Step 3: Run and commit**

Run the extended tests and `pnpm run typecheck`.

```bash
git add apps/web
git commit -m "feat(web): LCSP-999 start a selection from the current active rules" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 12: History comparison view

**Files:**
- Modify: `apps/web/src/features/admin/components/organisms/compliance-rule-set-result-page.tsx` (add a collapsible comparison section)
- Modify: `apps/web/src/features/admin/components/organisms/compliance-rule-set-history-table.tsx` (row link)
- Test: `apps/web/tests/rule-set-diff-ui.test.tsx` (extend)

**Interfaces:**
- Consumes: `useRuleSetDiff`, `RuleSetDiffPanel`.

- [ ] **Step 1: Failing test**

Render the result page section with `useRuleSetDiff` mocked: collapsed by default shows only the `diff.compareAction` button and makes no request (`enabled` false); clicking it shows `RuleSetDiffPanel`; with `?compare=1` initially open. A `isError` shows `diff.error`. Run → FAIL.

- [ ] **Step 2: Implement**

In the result page add a small organism-local section (or a new `rule-set-diff-section.tsx` molecule if the page grows) holding `const [open, setOpen] = useState(initialOpen)` where `initialOpen = useSearchParams().get("compare") === "1"`; call `useRuleSetDiff(ruleSetVersionId, open)`; render `diff.loading`, `diff.error`, or `<RuleSetDiffPanel diff={data} />`. In the history table, find the existing "View result" link (`Link` near the row actions) and add a second link to the same href with `?compare=1` labelled `pages.complianceRuleSets.diff.compareAction`, shown for every row (the server returns "no earlier version" for the first).

- [ ] **Step 3: Run and commit**

Run the extended tests, `pnpm run typecheck`, `rg -- '-\[' ` on changed files.

```bash
git add apps/web
git commit -m "feat(web): LCSP-999 compare a rule set with its previous version from history" -m "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Final verification

- [ ] **Step 1: Policy checks**
  - `pnpm run check:business-logic-docs` and `pnpm run test:business-logic-docs` — fix any new function missing the five headings; never regenerate the baseline.
  - `pnpm run check:contracts`
  - `rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b' <all changed .ts/.tsx files>` — expect no new matches.
  - `rg -- '-\[' <all changed .tsx files>` — expect no new arbitrary values that have a built-in equivalent.
  - Confirm every new display string is an i18n key present in both `en` and `vi`.
- [ ] **Step 2: Types and tests**
  - `pnpm run typecheck`
  - API unit: `pnpm --dir apps/api run test:unit`
  - DB-backed: run `preparation-rule-activation.postgres.integration.spec.ts` and the specs touched in Task 4 Step 6 against the disposable Postgres; record that they ran and passed (a skipped spec is not a pass).
  - Web: `pnpm run test:web` (or the scoped `tsx --test` files plus any suite that renders the two activation flows).
- [ ] **Step 3: Update the knowledge graph**

Run: `graphify update .`

- [ ] **Step 4: Spec coverage check**

Confirm against the spec: diff engine (Task 2) ✔; three endpoints (Tasks 5, 6, 7) ✔; shared assemble (Task 3) ✔; guard with replay skip and lock (Task 4) ✔; contracts incl. optional field and error code (Task 1) ✔; history compare, activation confirm, start-from-ACTIVE (Tasks 10-12) ✔; parity test (Task 5) ✔; guard handler test (Task 4) ✔. Note any deviation (baseline button only in the catalog workflow; history link opens the result page's comparison section instead of a dialog) in the PR description.
