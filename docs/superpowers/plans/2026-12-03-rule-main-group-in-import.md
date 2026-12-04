# Rule Main Group in Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every imported Assessment Rule declares its own `mainGroup` (11-group taxonomy V2); activation turns it into APPROVED group memberships, and the manual "Duyệt phân nhóm quy tắc" review (page, queue, submit/approve API) is removed.

**Architecture:** `mainGroup` is an enum field on the shared rule schema (optional) and the import rule schema (required). It is stored in `AssessmentRule.contract` by the existing `writeChildren`. A new activation step reads it and bulk-inserts self-approved `RuleCatalogGroupMembership` rows with labels from a single contracts config. The proposal table, proposal/submit/approve/pending endpoints and the web review UI are deleted. A Prisma migration swaps the enum, maps old rows and relaxes the two-person CHECK constraint.

**Tech Stack:** TypeScript, zod v4 (`@lcsp/contracts`), NestJS + Prisma/PostgreSQL (`apps/api`, Jest ESM), Next.js (`apps/web`, node:test), `@lcsp/i18n`.

**Spec:** `docs/superpowers/specs/2026-12-03-rule-main-group-in-import-design.md`

## Global Constraints

- Shell commands are prefixed with `rtk` (project `RTK.md`). Examples below show the prefix; keep it.
- Branch is `fix/LCSP-428-build-rule-group`. Commit messages follow `type: LCSP-428 <summary>` and end with the line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`. Commit only when a task's steps say so.
- Taxonomy: `RULE_CATALOG_TAXONOMY_VERSION = "LCSP_RULE_THEMES_V2"`; the 11 ids are exactly `CONSENT_AND_NOTICE`, `DATA_SUBJECT_RIGHTS`, `DATA_SHARING_AND_TRANSFER`, `DATA_MODEL_LIFECYCLE`, `CYBERSECURITY_TECHNICAL_CONTROLS`, `INCIDENT_AND_BREACH_RESPONSE`, `AI_RISK_MANAGEMENT_ASSURANCE`, `USER_FACING_TRANSPARENCY`, `HUMAN_OVERSIGHT_INTERVENTION`, `PROHIBITED_FUNCTIONS_CONTENT_SAFETY`, `AUDIT_TRACEABILITY_ACCOUNTABILITY`.
- Value sets are `as const` objects with derived types; no TS `enum`, no inline string-literal unions (AGENTS.md). Canonical values are `SCREAMING_SNAKE_CASE`.
- `ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION` stays `1`.
- Every new or changed business function carries a JSDoc block with exactly these headings: **Business purpose:**, **Business rules:**, **Execution flow:**, **Failure cases:**, **Side effects:** (AGENTS.md). Run `pnpm run check:business-logic-docs` at the end.
- Customer-facing copy in `apps/web` comes from `@lcsp/i18n`; group labels persisted by the API come only from the contracts config.
- Mock payloads stay under `apps/web/src/public/assets/mocks`.
- Group membership is presentation only; it never changes legal scope or applicability.
- Self-approval is deliberate: activation writes `submittedBy = approvedBy = activating actor`.
- Tasks 1-8 are one branch of work; per-task verification is targeted tests. Heavy gates run once in Task 10.

## File Structure

| File | Responsibility |
|---|---|
| `packages/contracts/src/assessment-domain/rule-groups.ts` | Group ids, taxonomy version, membership/ledger schemas (proposal/submit/approve/pending schemas removed in Task 9) |
| `packages/contracts/src/assessment-domain/rule-group-taxonomy.ts` (new) | One config: names/descriptions EN+VI per group, fixed import rationale |
| `packages/contracts/src/compliance-rule-set/schemas.ts` | `mainGroup` optional on the shared rule schema |
| `packages/contracts/src/legal-rule-catalog/index.ts` | `mainGroup` required on the import rule schema |
| `apps/api/src/modules/legal-rule-catalog/application/services/selected-output-validation.ts` | Replay comparison also compares declared groups |
| `apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.ts` (new) | Pure: read declared group, derive actor string, build membership rows |
| `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.ts` | `materializeApprovedGroupMemberships` + read-only `get` ledger |
| `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.service.ts` | Calls the materializer in both activation paths |
| `apps/api/src/modules/compliance-rule-set/presentation/http/compliance-rule-set-admin.controller.ts` | Only the ledger GET remains |
| `apps/api/prisma/schema.prisma` + migration `20261203120000_rule_group_taxonomy_v2` | Enum swap, row mapping, CHECK relax, drop proposal table |
| `apps/web/...` (deletions) | Review page, queue, queries, proxy, routes, schemas, types, i18n, tests |
| `d:\Capstone\LCSP-import-work\assign-main-groups.mjs` (outside repo) | Adds `mainGroup` to the 363 rules into a new `-grouped` directory |

---

### Task 1: Taxonomy V2 and group definitions in contracts

**Files:**
- Modify: `packages/contracts/src/assessment-domain/rule-groups.ts:2-11`
- Create: `packages/contracts/src/assessment-domain/rule-group-taxonomy.ts`
- Modify: `packages/contracts/src/assessment-domain/index.ts` (add one export line)
- Test: `packages/contracts/test/rule-group-taxonomy.spec.ts`

**Interfaces:**
- Produces: `RULE_CATALOG_GROUP_IDS` (11 keys), `RuleCatalogGroupId` type, `RULE_CATALOG_TAXONOMY_VERSION = "LCSP_RULE_THEMES_V2"`, `RULE_CATALOG_GROUP_DEFINITIONS: Readonly<Record<RuleCatalogGroupId, { nameEn: string; nameVi: string; descriptionEn: string; descriptionVi: string }>>`, `RULE_CATALOG_GROUP_IMPORT_RATIONALE: { en: string; vi: string }`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/contracts/test/rule-group-taxonomy.spec.ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_GROUP_IMPORT_RATIONALE,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "../src/assessment-domain/index.ts";

const V2_IDS = [
  "AI_RISK_MANAGEMENT_ASSURANCE",
  "AUDIT_TRACEABILITY_ACCOUNTABILITY",
  "CONSENT_AND_NOTICE",
  "CYBERSECURITY_TECHNICAL_CONTROLS",
  "DATA_MODEL_LIFECYCLE",
  "DATA_SHARING_AND_TRANSFER",
  "DATA_SUBJECT_RIGHTS",
  "HUMAN_OVERSIGHT_INTERVENTION",
  "INCIDENT_AND_BREACH_RESPONSE",
  "PROHIBITED_FUNCTIONS_CONTENT_SAFETY",
  "USER_FACING_TRANSPARENCY",
];

describe("rule catalog taxonomy V2", () => {
  it("declares exactly the eleven V2 groups under the V2 taxonomy version", () => {
    expect(Object.values(RULE_CATALOG_GROUP_IDS).sort()).toEqual(V2_IDS);
    expect(RULE_CATALOG_TAXONOMY_VERSION).toBe("LCSP_RULE_THEMES_V2");
  });

  it("retires the two V1-only groups", () => {
    const ids = Object.values(RULE_CATALOG_GROUP_IDS) as string[];
    expect(ids).not.toContain("ARCHITECTURE_SAFETY_BY_DESIGN");
    expect(ids).not.toContain("TESTING_CHANGE_ASSURANCE");
  });

  it("defines non-empty English and Vietnamese labels for every group", () => {
    expect(Object.keys(RULE_CATALOG_GROUP_DEFINITIONS).sort()).toEqual(V2_IDS);
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS)) {
      for (const text of Object.values(definition))
        expect(text.trim().length).toBeGreaterThan(0);
    }
    expect(RULE_CATALOG_GROUP_IMPORT_RATIONALE.en.length).toBeGreaterThan(0);
    expect(RULE_CATALOG_GROUP_IMPORT_RATIONALE.vi.length).toBeGreaterThan(0);
  });

  it("keeps SQL-safe labels because the migration copies them verbatim", () => {
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS))
      for (const text of Object.values(definition)) expect(text).not.toContain("'");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `rtk pnpm --filter @lcsp/contracts test -- rule-group-taxonomy`
Expected: FAIL — `RULE_CATALOG_GROUP_DEFINITIONS` is not exported / id lists differ.

- [ ] **Step 3: Replace the ids and version in `rule-groups.ts`**

Replace lines 2-11 (`RULE_CATALOG_TAXONOMY_VERSION` and `RULE_CATALOG_GROUP_IDS`) with:

```ts
export const RULE_CATALOG_TAXONOMY_VERSION = "LCSP_RULE_THEMES_V2" as const;

export const RULE_CATALOG_GROUP_IDS = {
  CONSENT_AND_NOTICE: "CONSENT_AND_NOTICE",
  DATA_SUBJECT_RIGHTS: "DATA_SUBJECT_RIGHTS",
  DATA_SHARING_AND_TRANSFER: "DATA_SHARING_AND_TRANSFER",
  DATA_MODEL_LIFECYCLE: "DATA_MODEL_LIFECYCLE",
  CYBERSECURITY_TECHNICAL_CONTROLS: "CYBERSECURITY_TECHNICAL_CONTROLS",
  INCIDENT_AND_BREACH_RESPONSE: "INCIDENT_AND_BREACH_RESPONSE",
  AI_RISK_MANAGEMENT_ASSURANCE: "AI_RISK_MANAGEMENT_ASSURANCE",
  USER_FACING_TRANSPARENCY: "USER_FACING_TRANSPARENCY",
  HUMAN_OVERSIGHT_INTERVENTION: "HUMAN_OVERSIGHT_INTERVENTION",
  PROHIBITED_FUNCTIONS_CONTENT_SAFETY: "PROHIBITED_FUNCTIONS_CONTENT_SAFETY",
  AUDIT_TRACEABILITY_ACCOUNTABILITY: "AUDIT_TRACEABILITY_ACCOUNTABILITY",
} as const;
export type RuleCatalogGroupId =
  (typeof RULE_CATALOG_GROUP_IDS)[keyof typeof RULE_CATALOG_GROUP_IDS];
```

- [ ] **Step 4: Create the definitions config**

```ts
// packages/contracts/src/assessment-domain/rule-group-taxonomy.ts
import { RULE_CATALOG_GROUP_IDS, type RuleCatalogGroupId } from "./rule-groups.ts";

/** Labels persisted with every group membership; the only place a group is named. */
export interface RuleCatalogGroupDefinition {
  readonly nameEn: string;
  readonly nameVi: string;
  readonly descriptionEn: string;
  readonly descriptionVi: string;
}

export const RULE_CATALOG_GROUP_DEFINITIONS: Readonly<
  Record<RuleCatalogGroupId, RuleCatalogGroupDefinition>
> = {
  [RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE]: {
    nameEn: "Consent and notice",
    nameVi: "Đồng ý và thông báo xử lý dữ liệu",
    descriptionEn:
      "Obtaining, recording and honouring consent, and telling data subjects what is processed and why.",
    descriptionVi:
      "Thu nhận, ghi nhận và tôn trọng sự đồng ý; thông báo cho chủ thể dữ liệu về nội dung và mục đích xử lý.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS]: {
    nameEn: "Data subject rights",
    nameVi: "Quyền của chủ thể dữ liệu",
    descriptionEn:
      "Access, correction, deletion, withdrawal and restriction requests, with channels and deadlines.",
    descriptionVi:
      "Tiếp nhận và xử lý yêu cầu xem, chỉnh sửa, xóa, rút đồng ý và hạn chế xử lý, kèm kênh và thời hạn.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_SHARING_AND_TRANSFER]: {
    nameEn: "Data sharing and transfer",
    nameVi: "Chia sẻ và chuyển giao dữ liệu",
    descriptionEn:
      "Disclosure to third parties, cross-border transfer, public release and advertising use of data.",
    descriptionVi:
      "Cung cấp cho bên thứ ba, chuyển xuyên biên giới, công khai và dùng dữ liệu cho quảng cáo.",
  },
  [RULE_CATALOG_GROUP_IDS.DATA_MODEL_LIFECYCLE]: {
    nameEn: "Data and model lifecycle",
    nameVi: "Vòng đời dữ liệu và mô hình",
    descriptionEn:
      "Collection limits, purpose, quality, provenance, retention, deletion and de-identification of data, including training data.",
    descriptionVi:
      "Giới hạn thu thập, mục đích, chất lượng, nguồn gốc, lưu trữ, xóa và khử nhận dạng dữ liệu, gồm dữ liệu huấn luyện.",
  },
  [RULE_CATALOG_GROUP_IDS.CYBERSECURITY_TECHNICAL_CONTROLS]: {
    nameEn: "Cybersecurity and technical controls",
    nameVi: "An ninh mạng và kiểm soát kỹ thuật",
    descriptionEn:
      "Access control, encryption, malware and intrusion defence, backup and secure system design.",
    descriptionVi:
      "Kiểm soát truy cập, mã hóa, phòng chống mã độc và xâm nhập, sao lưu và thiết kế hệ thống an toàn.",
  },
  [RULE_CATALOG_GROUP_IDS.INCIDENT_AND_BREACH_RESPONSE]: {
    nameEn: "Incident and breach response",
    nameVi: "Ứng phó sự cố và vi phạm dữ liệu",
    descriptionEn:
      "Detecting, recording, containing and notifying incidents and personal data breaches.",
    descriptionVi:
      "Phát hiện, ghi nhận, ngăn chặn và thông báo sự cố cùng vi phạm dữ liệu cá nhân.",
  },
  [RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE]: {
    nameEn: "AI risk management and assurance",
    nameVi: "Quản lý rủi ro và bảo đảm AI",
    descriptionEn:
      "Risk classification, risk controls, impact assessment, testing, controlled trials and change control.",
    descriptionVi:
      "Phân loại và kiểm soát rủi ro, đánh giá tác động, kiểm thử, thử nghiệm có kiểm soát và kiểm soát thay đổi.",
  },
  [RULE_CATALOG_GROUP_IDS.USER_FACING_TRANSPARENCY]: {
    nameEn: "AI transparency and labeling",
    nameVi: "Minh bạch và gắn nhãn AI",
    descriptionEn:
      "Disclosing AI use, capabilities and limits, and labeling AI-generated content.",
    descriptionVi:
      "Công bố việc dùng AI, năng lực và giới hạn, và gắn nhãn nội dung do AI tạo ra.",
  },
  [RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION]: {
    nameEn: "Human oversight and intervention",
    nameVi: "Giám sát và can thiệp của con người",
    descriptionEn:
      "Technical support for human monitoring, intervention and final decisions.",
    descriptionVi:
      "Hỗ trợ kỹ thuật cho giám sát, can thiệp và quyết định cuối cùng của con người.",
  },
  [RULE_CATALOG_GROUP_IDS.PROHIBITED_FUNCTIONS_CONTENT_SAFETY]: {
    nameEn: "Prohibited functions and content safety",
    nameVi: "Chức năng bị cấm và an toàn nội dung",
    descriptionEn:
      "No prohibited functions; preventing harmful, deceptive or discriminatory content and protecting children and vulnerable groups.",
    descriptionVi:
      "Không có chức năng bị cấm; ngăn nội dung gây hại, lừa dối hoặc phân biệt đối xử; bảo vệ trẻ em và nhóm dễ bị tổn thương.",
  },
  [RULE_CATALOG_GROUP_IDS.AUDIT_TRACEABILITY_ACCOUNTABILITY]: {
    nameEn: "Audit trail and accountability",
    nameVi: "Nhật ký, truy vết và giải trình",
    descriptionEn:
      "Logs, traceability, evidence retention, assigned responsibility and complaint handling.",
    descriptionVi:
      "Nhật ký, truy vết, lưu bằng chứng, phân định trách nhiệm và tiếp nhận khiếu nại.",
  },
};

/** Stored on every membership created from an import declaration. */
export const RULE_CATALOG_GROUP_IMPORT_RATIONALE = {
  en: "Main group declared by the Assessment Rule import document.",
  vi: "Nhóm chính được khai báo trong tài liệu import Assessment Rule.",
} as const;
```

- [ ] **Step 5: Export it from the barrel**

In `packages/contracts/src/assessment-domain/index.ts` add below `export * from "./rule-groups.ts";`:

```ts
export * from "./rule-group-taxonomy.ts";
```

- [ ] **Step 6: Run the test**

Run: `rtk pnpm --filter @lcsp/contracts test -- rule-group-taxonomy`
Expected: PASS (4 tests).

- [ ] **Step 7: Commit**

```bash
git add packages/contracts/src/assessment-domain packages/contracts/test/rule-group-taxonomy.spec.ts
git commit -m "feat: LCSP-428 introduce rule group taxonomy V2 and shared group definitions"
```

---

### Task 2: `mainGroup` on the rule schemas

**Files:**
- Modify: `packages/contracts/src/compliance-rule-set/schemas.ts` (the `assessmentRuleSchema` object, before its closing `.strict()` near line 373)
- Modify: `packages/contracts/src/legal-rule-catalog/index.ts:560-578` (`assessmentRuleImportRuleSchema`)
- Regenerate: the preparation JSON schema written by `packages/contracts/scripts/export-rule-set-preparation-schema.ts`
- Test: `packages/contracts/test/assessment-rule-main-group.spec.ts`

**Interfaces:**
- Consumes: `RULE_CATALOG_GROUP_IDS` from `packages/contracts/src/assessment-domain/rule-groups.ts` (Task 1).
- Produces: `assessmentRuleSchema.shape.mainGroup` optional enum; `assessmentRuleImportItemSchema` rule elements with required `mainGroup`. `AssessmentRuleImportRule["mainGroup"]` is `RuleCatalogGroupId`.

- [ ] **Step 1: Write the failing test**

```ts
// packages/contracts/test/assessment-rule-main-group.spec.ts
import { describe, expect, it } from "@jest/globals";
import { assessmentRuleSchema } from "../src/compliance-rule-set/index.ts";
import { assessmentRuleImportItemSchema } from "../src/legal-rule-catalog/index.ts";
import { RULE_CATALOG_GROUP_IDS } from "../src/assessment-domain/index.ts";

const importRuleShape = assessmentRuleImportItemSchema.shape.assessmentRules
  .element.shape;

describe("mainGroup on Assessment Rules", () => {
  it("is optional on the shared rule schema so agent output and legacy rules stay valid", () => {
    expect(assessmentRuleSchema.shape.mainGroup.safeParse(undefined).success).toBe(
      true,
    );
    expect(
      assessmentRuleSchema.shape.mainGroup.safeParse("NOT_A_GROUP").success,
    ).toBe(false);
  });

  it("is required on the import rule schema", () => {
    expect(importRuleShape.mainGroup.safeParse(undefined).success).toBe(false);
  });

  it.each(Object.values(RULE_CATALOG_GROUP_IDS))(
    "accepts the V2 group %s on import",
    (groupId) => {
      expect(importRuleShape.mainGroup.safeParse(groupId).success).toBe(true);
    },
  );

  it("rejects retired V1 group ids on import", () => {
    expect(
      importRuleShape.mainGroup.safeParse("ARCHITECTURE_SAFETY_BY_DESIGN").success,
    ).toBe(false);
    expect(
      importRuleShape.mainGroup.safeParse("TESTING_CHANGE_ASSURANCE").success,
    ).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `rtk pnpm --filter @lcsp/contracts test -- assessment-rule-main-group`
Expected: FAIL — `mainGroup` is undefined on both shapes.

- [ ] **Step 3: Add the optional field to the shared rule schema**

In `packages/contracts/src/compliance-rule-set/schemas.ts` add the import at the top with the other imports:

```ts
import { RULE_CATALOG_GROUP_IDS } from "../assessment-domain/rule-groups.ts";
```

and add this property inside `assessmentRuleSchema`, directly after the `sourceRefs: sourceRefListSchema,` line (the last property before `})` / `.strict()`):

```ts
    mainGroup: z
      .enum(RULE_CATALOG_GROUP_IDS)
      .optional()
      .describe(
        "Presentation group declared by an Assessment Rule import document. Omit in agent output; ungrouped rules render as a flat list.",
      ),
```

- [ ] **Step 4: Make it required on the import rule schema**

In `packages/contracts/src/legal-rule-catalog/index.ts` add `import { RULE_CATALOG_GROUP_IDS } from "../assessment-domain/rule-groups.ts";` to the imports, then change the `.extend({ criteria: ... })` of `assessmentRuleImportRuleSchema` so it also carries the group:

```ts
  .extend({
    mainGroup: z.enum(RULE_CATALOG_GROUP_IDS),
    criteria: z
      .array(
        assessmentRuleCriterionSchema.omit({ statement: true }).extend({
          legalRequirementIds: z.array(importId).min(1).max(64),
        }),
      )
      .min(1)
      .max(64),
  })
```

- [ ] **Step 5: Run the test**

Run: `rtk pnpm --filter @lcsp/contracts test -- assessment-rule-main-group`
Expected: PASS.

- [ ] **Step 6: Regenerate the exported preparation schema and verify the check**

Run: `rtk pnpm --filter @lcsp/contracts run export:rule-set-preparation-schema`
Then: `rtk git status --short packages/contracts`
Expected: the generated schema file shows as modified (it now lists optional `mainGroup`). Verify the build gate: `rtk pnpm --filter @lcsp/contracts run build`
Expected: exits 0 (the `--check` step passes).

- [ ] **Step 7: Commit**

```bash
git add packages/contracts
git commit -m "feat: LCSP-428 require mainGroup on imported Assessment Rules"
```

---

### Task 3: Replay comparison honors a changed group

`selectedScopeKey` hashes a fixed list of rule fields and must stay untouched (stored scope authorizations are keyed by it), so the group is compared separately.

**Files:**
- Modify: `apps/api/src/modules/legal-rule-catalog/application/services/selected-output-validation.ts:129-151`
- Modify (fixtures): `apps/api/src/modules/legal-rule-catalog/application/services/preparation-rule-import.spec.ts:104-118`
- Test: same spec file

**Interfaces:**
- Consumes: `assessmentRules[].mainGroup` (Task 2).
- Produces: `isIdenticalCurrentResult` returns `false` when the incoming output declares a group different from the stored one; an incoming output without a group never counts as a change.

- [ ] **Step 1: Update the import fixture so it satisfies the new contract**

In `preparation-rule-import.spec.ts`, add to the imports from `@lcsp/contracts/assessment-domain`... (add a new import line):

```ts
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
```

and add one property to the single assessment rule inside `request()` (after `concept: "Kiểm tra dấu máy đọc",`):

```ts
            mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
```

- [ ] **Step 2: Write the failing tests**

Add `isIdenticalCurrentResult` to the import from `./selected-output-validation.js` (line 38 becomes `import { isIdenticalCurrentResult, normalizeImportItem } from "./selected-output-validation.js";`) and append these two tests inside `describe("PreparationRuleService.importAssessmentRules", ...)` right after the test `"records a new revision when the legal material changes"`:

```ts
  it("records a new revision when only the declared main group changes", async () => {
    const first = setup();
    await first.subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    const stored = preparationRuleOutputSchema.parse(
      (
        first.tx.preparationRuleResult.create.mock.calls[0][0] as {
          data: { output: unknown };
        }
      ).data.output,
    );
    expect(stored.assessmentRules[0].mainGroup).toBe(
      RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
    );
    const regrouped = {
      ...stored,
      assessmentRules: stored.assessmentRules.map((rule) => ({
        ...rule,
        mainGroup: RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
      })),
    };
    const { subject, tx } = setup({
      id: uuid(7),
      revision: 1,
      inputFingerprint: preparationInputFingerprint(input),
      output: JSON.parse(canonicalJson(regrouped)) as unknown,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    });
    const result = await subject.importAssessmentRules(
      catalogId,
      request(),
      "admin-1",
      "cid",
    );
    expect(result.imported[0]).toMatchObject({ revision: 2, replayed: false });
    expect(tx.preparationRuleResult.create).toHaveBeenCalledTimes(1);
  });

  it("does not treat an output without a declared group as a change to a stored grouped result", () => {
    const grouped = normalizeImportItem(request().items[0], 0, "fixture");
    const ungrouped = {
      ...grouped,
      assessmentRules: grouped.assessmentRules.map(
        ({ mainGroup: _group, ...rule }) => rule,
      ),
    };
    const last = {
      inputFingerprint: preparationInputFingerprint(input),
      inputSnapshot: input as never,
      output: JSON.parse(canonicalJson(grouped)) as never,
      preparationRun: { executionState: AgentExecutionState.SUCCEEDED },
    };
    expect(
      isIdenticalCurrentResult(
        last,
        preparationInputFingerprint(input),
        input as never,
        ungrouped as never,
      ),
    ).toBe(true);
  });
```

- [ ] **Step 3: Run tests to verify the first new test fails**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/legal-rule-catalog/application/services/preparation-rule-import.spec.ts -t "main group"`
Expected: FAIL — the group-only change is reported as `replayed: true` (revision 1).

- [ ] **Step 4: Implement the group comparison**

In `selected-output-validation.ts` replace the body's final `return` of `isIdenticalCurrentResult` (currently lines 146-150) with:

```ts
  const stored = preparationRuleOutputSchema.safeParse(last.output);
  if (!stored.success) return false;
  // The scope key ignores presentation metadata, so a declared main group is compared on its own:
  // an output that declares a different group is a real change, one that declares none keeps the stored group.
  const storedGroups = new Map(
    stored.data.assessmentRules.map((rule) => [
      rule.assessmentRuleId,
      rule.mainGroup,
    ]),
  );
  const sameDeclaredGroups = output.assessmentRules.every(
    (rule) =>
      rule.mainGroup === undefined ||
      storedGroups.get(rule.assessmentRuleId) === rule.mainGroup,
  );
  return (
    sameDeclaredGroups &&
    selectedScopeKey(input, stored.data) === selectedScopeKey(input, output)
  );
```

Also extend the function's JSDoc **Business rules:** list with the bullet `- A declared main group is presentation metadata outside the legal-material key; a different declared group still counts as a change so re-importing a corrected group records a new revision.`

- [ ] **Step 5: Run the whole import spec**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/legal-rule-catalog/application/services/preparation-rule-import.spec.ts src/modules/legal-rule-catalog/application/services/portable-import-resolution.spec.ts`
Expected: PASS. If `portable-import-resolution.spec.ts` (or another spec) fails with a `mainGroup` issue, add `mainGroup: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,` to every import-document rule fixture that fails and re-run until green.

- [ ] **Step 6: Find any other import-document fixtures**

Run: `rtk rg -l "assessmentRules: \[" apps/api/src apps/api/test apps/web/tests tests --glob "!**/node_modules/**"`
For each hit that builds an *import document* (parsed by `assessmentRuleImportRequestSchema` / `assessmentRuleImportItemSchema`), add the same `mainGroup` property. Fixtures that build agent output or `AssessmentRule` rows stay unchanged.

- [ ] **Step 7: Commit**

```bash
git add apps/api apps/web tests
git commit -m "feat: LCSP-428 treat a changed declared main group as a new import revision"
```

---

### Task 4: Pure membership builder

**Files:**
- Create: `apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.ts`
- Test: `apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.spec.ts`

**Interfaces:**
- Consumes: `RULE_CATALOG_GROUP_IDS`, `RULE_CATALOG_GROUP_DEFINITIONS`, `RULE_CATALOG_GROUP_IMPORT_RATIONALE`, `RULE_CATALOG_TAXONOMY_VERSION`, `RuleCatalogGroupId` from `@lcsp/contracts/assessment-domain`.
- Produces:
  - `declaredMainGroup(contract: unknown): RuleCatalogGroupId | null`
  - `actorsOfPropositions(propositions: unknown[]): string`
  - `interface GroupableRule { assessmentRuleId: string; assessmentRuleVersion: string; ordinal: number; contract: unknown; actor: string; sourceReferences: { documentId: string; locator: string }[] }`
  - `interface GroupMembershipRow { assessmentRuleId; assessmentRuleVersion; groupId: RuleCatalogGroupId; taxonomyVersion: string; nameEn; nameVi; descriptionEn; descriptionVi; rationaleEn; rationaleVi; actor; lifecycleStage: string; sourceReferences; ordinal: number }`
  - `buildGroupMemberships(rules: GroupableRule[]): GroupMembershipRow[]`

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.spec.ts
import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "@lcsp/contracts/assessment-domain";
import {
  actorsOfPropositions,
  buildGroupMemberships,
  declaredMainGroup,
  type GroupableRule,
} from "./rule-group-memberships.js";

const rule = (id: string, mainGroup: unknown, ordinal = 0): GroupableRule => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "v1",
  ordinal,
  contract: { mainGroup },
  actor: "Nhà cung cấp",
  sourceReferences: [{ documentId: "doc-1", locator: "art-1" }],
});

describe("declaredMainGroup", () => {
  it("returns the declared group and ignores missing or unknown values", () => {
    expect(declaredMainGroup({ mainGroup: "DATA_SUBJECT_RIGHTS" })).toBe(
      RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS,
    );
    expect(declaredMainGroup({})).toBeNull();
    expect(declaredMainGroup({ mainGroup: "ARCHITECTURE_SAFETY_BY_DESIGN" })).toBeNull();
    expect(declaredMainGroup(null)).toBeNull();
    expect(declaredMainGroup("text")).toBeNull();
  });
});

describe("actorsOfPropositions", () => {
  it("joins distinct sorted actors and skips malformed propositions", () => {
    expect(
      actorsOfPropositions([
        { actor: "Bên xử lý" },
        { actor: "Bên kiểm soát" },
        { actor: "Bên xử lý" },
        null,
        [],
        { actor: 3 },
      ]),
    ).toBe("Bên kiểm soát; Bên xử lý");
  });
});

describe("buildGroupMemberships", () => {
  it("builds one row per rule that declares a group, with labels from the shared config", () => {
    const rows = buildGroupMemberships([
      rule("rule-a", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, 0),
      rule("rule-b", undefined, 1),
      rule("rule-c", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION, 2),
    ]);
    expect(rows.map((row) => row.assessmentRuleId)).toEqual(["rule-a", "rule-c"]);
    expect(rows[0]).toMatchObject({
      groupId: RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
      taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION,
      nameEn: RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn,
      nameVi: RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameVi,
      actor: "Nhà cung cấp",
      lifecycleStage: "SYSTEM_COMPLIANCE",
      ordinal: 0,
      sourceReferences: [{ documentId: "doc-1", locator: "art-1" }],
    });
    expect(rows[0].rationaleEn.length).toBeGreaterThan(0);
    expect(rows[1].ordinal).toBe(2);
  });

  it("returns no rows when no rule declares a group", () => {
    expect(buildGroupMemberships([rule("rule-a", undefined)])).toEqual([]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/domain/rule-group-memberships.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement**

```ts
// apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.ts
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_GROUP_IMPORT_RATIONALE,
  RULE_CATALOG_TAXONOMY_VERSION,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";

const KNOWN_GROUPS = new Set<string>(Object.values(RULE_CATALOG_GROUP_IDS));

/** One published Assessment Rule with the facts needed to place it in a group. */
export interface GroupableRule {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  ordinal: number;
  contract: unknown;
  actor: string;
  sourceReferences: { documentId: string; locator: string }[];
}

/** A membership ready to persist; review state and actor identity are added at the persistence boundary. */
export interface GroupMembershipRow {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  groupId: RuleCatalogGroupId;
  taxonomyVersion: string;
  nameEn: string;
  nameVi: string;
  descriptionEn: string;
  descriptionVi: string;
  rationaleEn: string;
  rationaleVi: string;
  actor: string;
  lifecycleStage: string;
  sourceReferences: { documentId: string; locator: string }[];
  ordinal: number;
}

/**
 * Business purpose: Read the main group an import document declared for a published Assessment Rule.
 *
 * Business rules:
 * - Only a group of the current taxonomy counts; absent, malformed or retired values mean the rule is ungrouped, never guessed.
 *
 * Execution flow:
 * 1. Require the stored rule contract to be an object.
 * 2. Accept its mainGroup only when it is a known group id.
 *
 * Failure cases:
 * - Anything else returns null, so the rule simply stays in the flat list.
 *
 * Side effects:
 * - Pure read; nothing is persisted.
 */
export function declaredMainGroup(contract: unknown): RuleCatalogGroupId | null {
  if (!contract || typeof contract !== "object" || Array.isArray(contract))
    return null;
  const value = (contract as Record<string, unknown>).mainGroup;
  return typeof value === "string" && KNOWN_GROUPS.has(value)
    ? (value as RuleCatalogGroupId)
    : null;
}

/**
 * Business purpose: Name who a rule's obligations bind, for display next to its group.
 *
 * Business rules:
 * - Actors come only from the legal requirement's own operative propositions; duplicates collapse and order is stable.
 *
 * Execution flow:
 * 1. Keep propositions that are objects with a string actor.
 * 2. Deduplicate, sort and join with "; ".
 *
 * Failure cases:
 * - Malformed propositions are skipped; no propositions yield an empty string.
 *
 * Side effects:
 * - Pure; nothing is persisted.
 */
export function actorsOfPropositions(propositions: unknown[]): string {
  return [
    ...new Set(
      propositions.flatMap((proposition) =>
        proposition &&
        typeof proposition === "object" &&
        !Array.isArray(proposition) &&
        typeof (proposition as Record<string, unknown>).actor === "string"
          ? [(proposition as { actor: string }).actor]
          : [],
      ),
    ),
  ]
    .sort()
    .join("; ");
}

/**
 * Business purpose: Turn the main groups declared at import into the group memberships customers see on the rule list.
 *
 * Business rules:
 * - A rule appears in exactly the group it declared; rules without a valid declaration get no membership and stay in the flat list.
 * - Group names and descriptions come only from the shared taxonomy config, never from the import document.
 * - Grouping is presentation only and never changes legal scope or applicability.
 *
 * Execution flow:
 * 1. Resolve each rule's declared group.
 * 2. Copy the group's labels, the fixed import rationale, the rule's actor, sources and order.
 *
 * Failure cases:
 * - Undeclared rules are omitted; an empty input yields no rows.
 *
 * Side effects:
 * - Pure; persistence happens in the activation transaction.
 */
export function buildGroupMemberships(rules: GroupableRule[]): GroupMembershipRow[] {
  return rules.flatMap((rule) => {
    const groupId = declaredMainGroup(rule.contract);
    if (!groupId) return [];
    const definition = RULE_CATALOG_GROUP_DEFINITIONS[groupId];
    return [
      {
        assessmentRuleId: rule.assessmentRuleId,
        assessmentRuleVersion: rule.assessmentRuleVersion,
        groupId,
        taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION,
        nameEn: definition.nameEn,
        nameVi: definition.nameVi,
        descriptionEn: definition.descriptionEn,
        descriptionVi: definition.descriptionVi,
        rationaleEn: RULE_CATALOG_GROUP_IMPORT_RATIONALE.en,
        rationaleVi: RULE_CATALOG_GROUP_IMPORT_RATIONALE.vi,
        actor: rule.actor,
        lifecycleStage: "SYSTEM_COMPLIANCE",
        sourceReferences: rule.sourceReferences,
        ordinal: rule.ordinal,
      },
    ];
  });
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/domain/rule-group-memberships.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.ts apps/api/src/modules/compliance-rule-set/domain/rule-group-memberships.spec.ts
git commit -m "feat: LCSP-428 build group memberships from declared main groups"
```

---

### Task 5: Activation writes approved memberships; review API removed

**Files:**
- Rewrite: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.ts`
- Modify: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.service.ts:326-328` and `:619-622`
- Modify: `apps/api/src/modules/compliance-rule-set/presentation/http/compliance-rule-set-admin.controller.ts` (remove `pendingGroups`, `proposal`, `submitGroups`, `approveGroups` and their now-unused imports)
- Test: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.spec.ts`

**Interfaces:**
- Consumes: `buildGroupMemberships`, `actorsOfPropositions`, `GroupableRule` (Task 4).
- Produces: `materializeApprovedGroupMemberships(tx: Prisma.TransactionClient, ruleSetVersionId: string, actorId: string): Promise<number>` (rows written); `RuleCatalogGroupsService.get(ruleSetVersionId)` unchanged read-only ledger.

- [ ] **Step 1: Write the failing test**

```ts
// apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.spec.ts
import { describe, expect, it, jest } from "@jest/globals";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import {
  RuleCatalogGroupId,
  RuleCatalogReviewState,
  type Prisma,
} from "@prisma/client";
import { materializeApprovedGroupMemberships } from "./rule-catalog-groups.service.js";

type Call = (...args: unknown[]) => Promise<unknown>;

const requirement = (overrides: Record<string, unknown> = {}) => ({
  operativePropositions: [{ actor: "Nhà cung cấp" }],
  provenance: [{ documentId: "doc-1", locator: "art-1::cl-1" }],
  claimBindings: [],
  ...overrides,
});
const row = (
  id: string,
  ordinal: number,
  mainGroup: unknown,
  legalRequirement = requirement(),
) => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "v1",
  ordinal,
  contract: mainGroup === undefined ? {} : { mainGroup },
  legalRequirementLinks: [{ legalRequirement }],
});

function tx(rows: unknown[]) {
  const findMany = jest.fn<Call>().mockResolvedValue(rows);
  const createMany = jest.fn<Call>().mockResolvedValue({ count: 0 });
  return {
    client: {
      assessmentRule: { findMany },
      ruleCatalogGroupMembership: { createMany },
    } as unknown as Prisma.TransactionClient,
    findMany,
    createMany,
  };
}

describe("materializeApprovedGroupMemberships", () => {
  it("self-approves one membership per rule that declares a group", async () => {
    const { client, createMany } = tx([
      row("rule-a", 0, RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
      row("rule-b", 1, undefined),
    ]);
    const written = await materializeApprovedGroupMemberships(
      client,
      "version-1",
      "admin-1",
    );
    expect(written).toBe(1);
    const { data, skipDuplicates } = createMany.mock.calls[0][0] as {
      data: Record<string, unknown>[];
      skipDuplicates: boolean;
    };
    expect(skipDuplicates).toBe(true);
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({
      ruleSetVersionId: "version-1",
      assessmentRuleId: "rule-a",
      groupId: RuleCatalogGroupId.DATA_SUBJECT_RIGHTS,
      state: RuleCatalogReviewState.APPROVED,
      submittedBy: "admin-1",
      approvedBy: "admin-1",
      actor: "Nhà cung cấp",
      sourceReferences: [{ documentId: "doc-1", locator: "art-1::cl-1" }],
    });
    expect(data[0].approvedAt).toBeInstanceOf(Date);
    expect(typeof data[0].id).toBe("string");
  });

  it("writes nothing when no rule declares a group", async () => {
    const { client, createMany } = tx([row("rule-a", 0, undefined)]);
    expect(
      await materializeApprovedGroupMemberships(client, "version-1", "admin-1"),
    ).toBe(0);
    expect(createMany).not.toHaveBeenCalled();
  });

  it("falls back to operative-claim sources when a requirement has no chunk provenance", async () => {
    const { client, createMany } = tx([
      row(
        "rule-a",
        0,
        RULE_CATALOG_GROUP_IDS.CYBERSECURITY_TECHNICAL_CONTROLS,
        requirement({
          provenance: [],
          claimBindings: [
            {
              claim: {
                sources: [
                  { sourceNode: { documentId: "doc-2", structuralPath: "art-9" } },
                ],
              },
            },
          ],
        }),
      ),
    ]);
    await materializeApprovedGroupMemberships(client, "version-1", "admin-1");
    const { data } = createMany.mock.calls[0][0] as {
      data: { sourceReferences: unknown }[];
    };
    expect(data[0].sourceReferences).toEqual([
      { documentId: "doc-2", locator: "art-9" },
    ]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.spec.ts`
Expected: FAIL — `materializeApprovedGroupMemberships` is not exported.

- [ ] **Step 3: Rewrite `rule-catalog-groups.service.ts`**

Replace the whole file with (the `get` body is the existing one, unchanged; `digestRows` is kept):

```ts
import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  Prisma,
  LegalClaimAccountingRole,
  AuthoredLocalizationState,
  RuleCatalogGroupId,
  RuleCatalogReviewState,
} from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  authoredFields,
  hasReviewedLocale,
} from "../../../../platform/localization/authored-localization.service.js";
import {
  actorsOfPropositions,
  buildGroupMemberships,
  type GroupableRule,
} from "../../domain/rule-group-memberships.js";

/**
 * Business purpose: Fingerprint a membership snapshot so the read-only ledger exposes a stable digest.
 *
 * Business rules:
 * - Labels, ordering, rule versions and review metadata are included in the digest.
 *
 * Execution flow:
 * 1. Serialize the supplied rows deterministically and hash their JSON bytes.
 *
 * Failure cases:
 * - Unsupported serialization fails rather than generating a guessed digest.
 *
 * Side effects:
 * - None: computes a membership fingerprint.
 */
const digestRows = (rows: unknown[]) =>
  createHash("sha256").update(JSON.stringify(rows)).digest("hex");

/**
 * Business purpose: Give every published Assessment Rule the main group its import document declared, approved from the moment its Rule Set is activated.
 *
 * Business rules:
 * - Only a rule whose stored contract declares a current-taxonomy group gets a membership; undeclared rules stay ungrouped and visible in the flat list.
 * - The activating actor is recorded as both submitter and approver: grouping is presentation only and never changes legal scope or applicability, so no second reviewer is required.
 * - Source references come from the requirement's chunk provenance, or from its operative claims when it has none.
 *
 * Execution flow:
 * 1. Read the Rule Set's rules in order with their requirements, provenance and operative claim sources.
 * 2. Derive actor and sources per rule and build membership rows from the declared groups.
 * 3. Insert them as APPROVED rows, skipping any pair that already exists.
 *
 * Failure cases:
 * - A database failure aborts the surrounding activation transaction; nothing is half-written.
 *
 * Side effects:
 * - Inserts RuleCatalogGroupMembership rows inside the caller's activation transaction; no events, notifications or external calls.
 */
export async function materializeApprovedGroupMemberships(
  tx: Prisma.TransactionClient,
  ruleSetVersionId: string,
  actorId: string,
): Promise<number> {
  const rules = await tx.assessmentRule.findMany({
    where: { ruleSetVersionId },
    orderBy: { ordinal: "asc" },
    include: {
      legalRequirementLinks: {
        include: {
          legalRequirement: {
            include: {
              provenance: true,
              claimBindings: {
                where: { role: LegalClaimAccountingRole.OPERATIVE_PROPOSITION },
                include: {
                  claim: {
                    select: {
                      sources: {
                        select: {
                          sourceNode: {
                            select: { documentId: true, structuralPath: true },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  const groupable: GroupableRule[] = rules.map((rule) => {
    const requirements = rule.legalRequirementLinks.map(
      (link) => link.legalRequirement,
    );
    const sourceReferences = requirements
      .flatMap((requirement) =>
        // Use source nodes bound to this published graph when the requirement has no chunk provenance.
        requirement.provenance.length
          ? requirement.provenance.map(({ documentId, locator }) => ({
              documentId,
              locator,
            }))
          : requirement.claimBindings.flatMap(({ claim }) =>
              claim.sources.map(({ sourceNode }) => ({
                documentId: sourceNode.documentId,
                locator: sourceNode.structuralPath,
              })),
            ),
      )
      .sort(
        (a, b) =>
          a.documentId.localeCompare(b.documentId) ||
          a.locator.localeCompare(b.locator),
      );
    return {
      assessmentRuleId: rule.assessmentRuleId,
      assessmentRuleVersion: rule.assessmentRuleVersion,
      ordinal: rule.ordinal,
      contract: rule.contract,
      actor: actorsOfPropositions(
        requirements.flatMap((requirement) =>
          Array.isArray(requirement.operativePropositions)
            ? requirement.operativePropositions
            : [],
        ),
      ),
      sourceReferences,
    };
  });
  const memberships = buildGroupMemberships(groupable);
  if (!memberships.length) return 0;
  const approvedAt = new Date();
  await tx.ruleCatalogGroupMembership.createMany({
    data: memberships.map((membership) => ({
      id: randomUUID(),
      ruleSetVersionId,
      ...membership,
      // Contract ids equal the Prisma enum member names; this is the explicit persistence boundary.
      groupId: RuleCatalogGroupId[membership.groupId],
      state: RuleCatalogReviewState.APPROVED,
      submittedBy: actorId,
      approvedBy: actorId,
      approvedAt,
    })),
    skipDuplicates: true,
  });
  return memberships.length;
}

/** Read-only view of a Rule Set's approved group memberships and localization readiness. */
@Injectable()
export class RuleCatalogGroupsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Expose the version-bound group membership ledger for authorized administration.
   *
   * Business rules:
   * - This read does not confer taxonomy, legal or activation approval.
   *
   * Execution flow:
   * 1. Load ordered memberships for the requested Rule Set and compute their snapshot digest.
   * 2. Count the latest localization jobs per authored field as ready, pending or failed.
   *
   * Failure cases:
   * - Persistence errors propagate without inventing group assignments.
   *
   * Side effects:
   * - Read membership and localization records only.
   */
  async get(ruleSetVersionId: string) {
    const memberships = await this.prisma.ruleCatalogGroupMembership.findMany({
      where: { ruleSetVersionId },
      orderBy: { assessmentRuleId: "asc" },
    });
    const jobs = await this.prisma.authoredLocalizationRequest.findMany({
      where: { scopeId: ruleSetVersionId },
      orderBy: [{ translationRevision: "desc" }, { id: "asc" }],
      include: { revision: true },
    });
    const latest = new Map<string, (typeof jobs)[number]>();
    for (const job of jobs) {
      const key = JSON.stringify([
        job.entityType,
        job.entityId,
        job.canonicalRevision,
        job.canonicalDigest,
        job.fieldPath,
        job.locale,
      ]);
      if (!latest.has(key)) latest.set(key, job);
    }
    const localization = { ready: 0, pending: 0, failed: 0 };
    for (const job of latest.values()) {
      if (hasReviewedLocale(job)) localization.ready++;
      else if (job.state === AuthoredLocalizationState.FAILED)
        localization.failed++;
      else localization.pending++;
    }
    const [canonicalRules, canonicalRequirements] = await Promise.all([
      this.prisma.assessmentRule.findMany({ where: { ruleSetVersionId } }),
      this.prisma.legalRequirement.findMany({ where: { ruleSetVersionId } }),
    ]);
    const expected = [...canonicalRules, ...canonicalRequirements].reduce(
      (sum, row) => sum + authoredFields(row).length * 2,
      0,
    );
    localization.pending += Math.max(0, expected - latest.size);
    return {
      memberships,
      membershipDigest: digestRows(memberships),
      localization,
    };
  }
}
```

- [ ] **Step 4: Run the service spec**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/infrastructure/persistence/rule-catalog-groups.service.spec.ts`
Expected: PASS (3 tests). (This needs the regenerated Prisma client from Task 6 only for `RuleCatalogGroupId` members; if it fails on a missing enum member, run Task 6 steps 1-4 first, then re-run.)

- [ ] **Step 5: Wire both activation paths**

In `compliance-rule-set-activation.service.ts`, replace the block at lines 326-328:

```ts
      const { materializeGroupingProposal } =
        await import("./rule-catalog-groups.service.js");
      await materializeGroupingProposal(tx, ruleSet.id, ruleSet.ruleSetDigest);
```

with:

```ts
      const { materializeApprovedGroupMemberships } =
        await import("./rule-catalog-groups.service.js");
      await materializeApprovedGroupMemberships(tx, ruleSet.id, actorId);
```

and replace the block at lines 619-622:

```ts
    // Selected and full-source publications share the same grouping readiness boundary.
    const { materializeGroupingProposal } =
      await import("./rule-catalog-groups.service.js");
    await materializeGroupingProposal(tx, ruleSet.id, ruleSet.ruleSetDigest);
```

with:

```ts
    // Selected and full-source publications share the same self-approved grouping boundary.
    const { materializeApprovedGroupMemberships } =
      await import("./rule-catalog-groups.service.js");
    await materializeApprovedGroupMemberships(tx, ruleSet.id, actorId);
```

Both `commit(tx, ctx, actorId, ...)` (line ~184) and `commitSelected(tx, ctx, actorId)` (line 548) already have `actorId` in scope. Update the `commit` and `commitSelected` JSDoc **Side effects:** to add "Writes APPROVED group memberships for rules whose import declared a main group."

- [ ] **Step 6: Remove the review routes from the controller**

In `compliance-rule-set-admin.controller.ts` delete the methods `pendingGroups` (`@Get("groups/pending")`), `proposal` (`@Get(":ruleSetVersionId/groups/proposal")`), `submitGroups` (`@Post(":ruleSetVersionId/groups")`) and `approveGroups` (`@Post(":ruleSetVersionId/groups/approval")`) together with their JSDoc blocks. Keep:

```ts
  @Get(":ruleSetVersionId/groups")
  async groups(@Param("ruleSetVersionId", new ParseUUIDPipe()) id: string) {
    return resultEnvelope(await this.catalogGroups.get(id));
  }
```

Then remove imports that became unused (`submitRuleCatalogGroupsSchema`, `approveRuleCatalogGroupsSchema`, `SubmitRuleCatalogGroups`, and `Post`/`Body`/`HttpCode`/`HttpStatus`/`ZodValidationPipe`/`randomUUID` only if the compiler/eslint reports them unused — other handlers in the file may still use them).

Run: `rtk pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json`
Expected: no errors in the controller or activation service. (Errors in `apps/api/test/rule-grouping-workflow.integration.spec.ts` are fixed in Task 7.)

- [ ] **Step 7: Run the controller and activation specs**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/presentation/http/compliance-rule-set-admin.controller.spec.ts src/modules/compliance-rule-set/infrastructure/persistence/compliance-rule-set-activation.selected-bindings.spec.ts`
Expected: PASS. If the activation spec mocks `rule-catalog-groups.service.js`, rename the mocked symbol to `materializeApprovedGroupMemberships`.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/modules/compliance-rule-set
git commit -m "feat: LCSP-428 self-approve declared groups at activation and drop review endpoints"
```

---

### Task 6: Prisma schema and migration

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (enum `RuleCatalogGroupId` at ~line 151; remove model `RuleCatalogGroupingProposal` at ~line 190; remove field `groupingProposal` at ~line 2272 in `ComplianceRuleSetVersion`)
- Create: `apps/api/prisma/migrations/20261203120000_rule_group_taxonomy_v2/migration.sql`
- Test: `apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-group-taxonomy-migration.spec.ts`

**Interfaces:**
- Consumes: `RULE_CATALOG_GROUP_IDS`, `RULE_CATALOG_GROUP_DEFINITIONS`, `RULE_CATALOG_TAXONOMY_VERSION` (Task 1).
- Produces: Prisma enum `RuleCatalogGroupId` with the 11 V2 members; no `RuleCatalogGroupingProposal`; membership CHECK allows `approvedBy = submittedBy`.

- [ ] **Step 1: Write the failing consistency test**

```ts
// apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-group-taxonomy-migration.spec.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "@lcsp/contracts/assessment-domain";
import { RuleCatalogGroupId } from "@prisma/client";

const sql = readFileSync(
  join(
    process.cwd(),
    "prisma/migrations/20261203120000_rule_group_taxonomy_v2/migration.sql",
  ),
  "utf8",
);

describe("rule group taxonomy V2 migration", () => {
  it("keeps the Prisma enum identical to the contract group ids", () => {
    expect(Object.keys(RuleCatalogGroupId).sort()).toEqual(
      Object.values(RULE_CATALOG_GROUP_IDS).sort(),
    );
  });

  it("creates the enum with every contract group id", () => {
    for (const id of Object.values(RULE_CATALOG_GROUP_IDS))
      expect(sql).toContain(`'${id}'`);
  });

  it("copies the labels of every group from the shared config", () => {
    expect(sql).toContain(`'${RULE_CATALOG_TAXONOMY_VERSION}'`);
    for (const definition of Object.values(RULE_CATALOG_GROUP_DEFINITIONS))
      for (const text of Object.values(definition)) expect(sql).toContain(text);
  });

  it("maps the retired V1 groups, allows self-approval and drops the proposal table", () => {
    expect(sql).toContain(
      "WHEN 'ARCHITECTURE_SAFETY_BY_DESIGN' THEN 'CYBERSECURITY_TECHNICAL_CONTROLS'",
    );
    expect(sql).toContain(
      "WHEN 'TESTING_CHANGE_ASSURANCE' THEN 'AI_RISK_MANAGEMENT_ASSURANCE'",
    );
    expect(sql).toContain('DROP TABLE "RuleCatalogGroupingProposal"');
    expect(sql).toContain('"approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL');
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/infrastructure/persistence/rule-group-taxonomy-migration.spec.ts`
Expected: FAIL — migration file does not exist.

- [ ] **Step 3: Update `schema.prisma`**

Replace the enum:

```prisma
enum RuleCatalogGroupId {
  CONSENT_AND_NOTICE
  DATA_SUBJECT_RIGHTS
  DATA_SHARING_AND_TRANSFER
  DATA_MODEL_LIFECYCLE
  CYBERSECURITY_TECHNICAL_CONTROLS
  INCIDENT_AND_BREACH_RESPONSE
  AI_RISK_MANAGEMENT_ASSURANCE
  USER_FACING_TRANSPARENCY
  HUMAN_OVERSIGHT_INTERVENTION
  PROHIBITED_FUNCTIONS_CONTENT_SAFETY
  AUDIT_TRACEABILITY_ACCOUNTABILITY
}
```

Delete the whole `model RuleCatalogGroupingProposal { ... }` block and, in `model ComplianceRuleSetVersion`, delete the line `  groupingProposal RuleCatalogGroupingProposal?`. Keep `enum RuleCatalogReviewState` unchanged.

- [ ] **Step 4: Write the migration**

```sql
-- apps/api/prisma/migrations/20261203120000_rule_group_taxonomy_v2/migration.sql
-- Import-declared main groups are self-approved at activation, so the two-person CHECK is relaxed:
-- an APPROVED row still needs an approver and a timestamp.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = '"RuleCatalogGroupMembership"'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%submittedBy%'
  LOOP
    EXECUTE format('ALTER TABLE "RuleCatalogGroupMembership" DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE "RuleCatalogGroupMembership"
  ADD CONSTRAINT "RuleCatalogGroupMembership_approved_has_approver"
  CHECK ("state" <> 'APPROVED' OR ("approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL));

-- Taxonomy V2: swap the enum, mapping the two retired V1 groups to their successors.
ALTER TYPE "RuleCatalogGroupId" RENAME TO "RuleCatalogGroupId_v1";
CREATE TYPE "RuleCatalogGroupId" AS ENUM (
  'CONSENT_AND_NOTICE',
  'DATA_SUBJECT_RIGHTS',
  'DATA_SHARING_AND_TRANSFER',
  'DATA_MODEL_LIFECYCLE',
  'CYBERSECURITY_TECHNICAL_CONTROLS',
  'INCIDENT_AND_BREACH_RESPONSE',
  'AI_RISK_MANAGEMENT_ASSURANCE',
  'USER_FACING_TRANSPARENCY',
  'HUMAN_OVERSIGHT_INTERVENTION',
  'PROHIBITED_FUNCTIONS_CONTENT_SAFETY',
  'AUDIT_TRACEABILITY_ACCOUNTABILITY'
);
ALTER TABLE "RuleCatalogGroupMembership"
  ALTER COLUMN "groupId" TYPE "RuleCatalogGroupId"
  USING (
    CASE "groupId"::text
      WHEN 'ARCHITECTURE_SAFETY_BY_DESIGN' THEN 'CYBERSECURITY_TECHNICAL_CONTROLS'
      WHEN 'TESTING_CHANGE_ASSURANCE' THEN 'AI_RISK_MANAGEMENT_ASSURANCE'
      ELSE "groupId"::text
    END
  )::"RuleCatalogGroupId";
DROP TYPE "RuleCatalogGroupId_v1";

-- Re-label every stored membership with the V2 name and description of its (possibly remapped) group.
UPDATE "RuleCatalogGroupMembership" AS m
SET "taxonomyVersion" = 'LCSP_RULE_THEMES_V2',
    "nameEn" = v."nameEn",
    "nameVi" = v."nameVi",
    "descriptionEn" = v."descriptionEn",
    "descriptionVi" = v."descriptionVi"
FROM (VALUES
  ('CONSENT_AND_NOTICE', 'Consent and notice', 'Đồng ý và thông báo xử lý dữ liệu', 'Obtaining, recording and honouring consent, and telling data subjects what is processed and why.', 'Thu nhận, ghi nhận và tôn trọng sự đồng ý; thông báo cho chủ thể dữ liệu về nội dung và mục đích xử lý.'),
  ('DATA_SUBJECT_RIGHTS', 'Data subject rights', 'Quyền của chủ thể dữ liệu', 'Access, correction, deletion, withdrawal and restriction requests, with channels and deadlines.', 'Tiếp nhận và xử lý yêu cầu xem, chỉnh sửa, xóa, rút đồng ý và hạn chế xử lý, kèm kênh và thời hạn.'),
  ('DATA_SHARING_AND_TRANSFER', 'Data sharing and transfer', 'Chia sẻ và chuyển giao dữ liệu', 'Disclosure to third parties, cross-border transfer, public release and advertising use of data.', 'Cung cấp cho bên thứ ba, chuyển xuyên biên giới, công khai và dùng dữ liệu cho quảng cáo.'),
  ('DATA_MODEL_LIFECYCLE', 'Data and model lifecycle', 'Vòng đời dữ liệu và mô hình', 'Collection limits, purpose, quality, provenance, retention, deletion and de-identification of data, including training data.', 'Giới hạn thu thập, mục đích, chất lượng, nguồn gốc, lưu trữ, xóa và khử nhận dạng dữ liệu, gồm dữ liệu huấn luyện.'),
  ('CYBERSECURITY_TECHNICAL_CONTROLS', 'Cybersecurity and technical controls', 'An ninh mạng và kiểm soát kỹ thuật', 'Access control, encryption, malware and intrusion defence, backup and secure system design.', 'Kiểm soát truy cập, mã hóa, phòng chống mã độc và xâm nhập, sao lưu và thiết kế hệ thống an toàn.'),
  ('INCIDENT_AND_BREACH_RESPONSE', 'Incident and breach response', 'Ứng phó sự cố và vi phạm dữ liệu', 'Detecting, recording, containing and notifying incidents and personal data breaches.', 'Phát hiện, ghi nhận, ngăn chặn và thông báo sự cố cùng vi phạm dữ liệu cá nhân.'),
  ('AI_RISK_MANAGEMENT_ASSURANCE', 'AI risk management and assurance', 'Quản lý rủi ro và bảo đảm AI', 'Risk classification, risk controls, impact assessment, testing, controlled trials and change control.', 'Phân loại và kiểm soát rủi ro, đánh giá tác động, kiểm thử, thử nghiệm có kiểm soát và kiểm soát thay đổi.'),
  ('USER_FACING_TRANSPARENCY', 'AI transparency and labeling', 'Minh bạch và gắn nhãn AI', 'Disclosing AI use, capabilities and limits, and labeling AI-generated content.', 'Công bố việc dùng AI, năng lực và giới hạn, và gắn nhãn nội dung do AI tạo ra.'),
  ('HUMAN_OVERSIGHT_INTERVENTION', 'Human oversight and intervention', 'Giám sát và can thiệp của con người', 'Technical support for human monitoring, intervention and final decisions.', 'Hỗ trợ kỹ thuật cho giám sát, can thiệp và quyết định cuối cùng của con người.'),
  ('PROHIBITED_FUNCTIONS_CONTENT_SAFETY', 'Prohibited functions and content safety', 'Chức năng bị cấm và an toàn nội dung', 'No prohibited functions; preventing harmful, deceptive or discriminatory content and protecting children and vulnerable groups.', 'Không có chức năng bị cấm; ngăn nội dung gây hại, lừa dối hoặc phân biệt đối xử; bảo vệ trẻ em và nhóm dễ bị tổn thương.'),
  ('AUDIT_TRACEABILITY_ACCOUNTABILITY', 'Audit trail and accountability', 'Nhật ký, truy vết và giải trình', 'Logs, traceability, evidence retention, assigned responsibility and complaint handling.', 'Nhật ký, truy vết, lưu bằng chứng, phân định trách nhiệm và tiếp nhận khiếu nại.')
) AS v("groupId", "nameEn", "nameVi", "descriptionEn", "descriptionVi")
WHERE m."groupId"::text = v."groupId";

-- The proposal table only held derived, never-assigned proposals.
DROP TABLE "RuleCatalogGroupingProposal";
```

- [ ] **Step 5: Generate the client and run the consistency test**

Run: `rtk pnpm --dir apps/api exec prisma generate`
Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts src/modules/compliance-rule-set/infrastructure/persistence/rule-group-taxonomy-migration.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Verify the migration against a real database (if one is available)**

Run: `rtk pnpm --dir apps/api exec prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code`
Expected: exit 0 (no drift between migrations and `schema.prisma`). If no shadow database exists, record in the task report that this check was not run.

- [ ] **Step 7: Commit**

```bash
git add apps/api/prisma apps/api/src/modules/compliance-rule-set/infrastructure/persistence/rule-group-taxonomy-migration.spec.ts
git commit -m "feat: LCSP-428 migrate rule groups to taxonomy V2 and allow self-approval"
```

---

### Task 7: Update remaining V1 references in API tests and mocks

**Files:**
- Delete: `apps/api/test/rule-grouping-workflow.integration.spec.ts` (it exercises only the removed proposal/submit/approve flow)
- Modify: `apps/api/test/localized-assessment-read.spec.ts:743`
- Modify: `apps/web/src/public/assets/mocks/localized-assessment-wire.json` (the six `TESTING_CHANGE_ASSURANCE` occurrences)
- Modify: `apps/web/src/public/assets/mocks/rule-grouping-review.json` (`ARCHITECTURE_SAFETY_BY_DESIGN` occurrences in `ruleCatalog`)

**Interfaces:**
- Consumes: `RULE_CATALOG_GROUP_IDS`, `RULE_CATALOG_GROUP_DEFINITIONS` (Task 1).

- [ ] **Step 1: Delete the obsolete integration spec**

Run: `rtk git rm apps/api/test/rule-grouping-workflow.integration.spec.ts`

- [ ] **Step 2: Update the TypeScript spec reference**

In `apps/api/test/localized-assessment-read.spec.ts` line 743 change `RULE_CATALOG_GROUP_IDS.TESTING_CHANGE_ASSURANCE` to `RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE`. In the same file, replace any nearby expectations of the old English/Vietnamese labels ("Testing and Change Assurance" / "Kiểm thử và bảo đảm thay đổi") with `RULE_CATALOG_GROUP_DEFINITIONS.AI_RISK_MANAGEMENT_ASSURANCE.nameEn` / `.nameVi` (import it from `@lcsp/contracts/assessment-domain`).

- [ ] **Step 3: Re-label the two mock JSON files from the shared config**

Run this once from `apps/api` (it rewrites ids, then every object that has a `groupId` gets its names and descriptions from the config; `sed`-style edits would leave stale labels):

```bash
rtk pnpm --dir apps/api exec tsx -e '
import { readFileSync, writeFileSync } from "node:fs";
import { RULE_CATALOG_GROUP_DEFINITIONS, RULE_CATALOG_TAXONOMY_VERSION } from "@lcsp/contracts/assessment-domain";
const files = [
  "../web/src/public/assets/mocks/localized-assessment-wire.json",
  "../web/src/public/assets/mocks/rule-grouping-review.json",
];
const remap = { ARCHITECTURE_SAFETY_BY_DESIGN: "CYBERSECURITY_TECHNICAL_CONTROLS", TESTING_CHANGE_ASSURANCE: "AI_RISK_MANAGEMENT_ASSURANCE" };
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== "object") return;
  if (typeof node.groupId === "string") {
    node.groupId = remap[node.groupId] ?? node.groupId;
    const d = RULE_CATALOG_GROUP_DEFINITIONS[node.groupId];
    if (d) Object.assign(node, { taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION, ...Object.fromEntries(Object.keys(d).filter((k) => k in node).map((k) => [k, d[k]])) });
    if ("taxonomyVersion" in node) node.taxonomyVersion = RULE_CATALOG_TAXONOMY_VERSION;
  }
  Object.values(node).forEach(walk);
};
for (const f of files) { const j = JSON.parse(readFileSync(f, "utf8")); walk(j); writeFileSync(f, JSON.stringify(j, null, 2) + "\n"); }
'
```

Then: `rtk git diff --stat apps/web/src/public/assets/mocks` — expect only these two files, with group id/label/taxonomy changes. Check that no other formatting churn appears (if the JSON used a different indent, run `rtk pnpm exec prettier --write` on those two files and re-check the diff is limited to group fields).

- [ ] **Step 4: Verify no V1 id is left in code or mocks**

Run: `rtk rg "ARCHITECTURE_SAFETY_BY_DESIGN|TESTING_CHANGE_ASSURANCE" apps packages tests --glob "!**/node_modules/**" --glob "!**/dist/**" --glob "!apps/api/prisma/migrations/**"`
Expected: matches only in `packages/i18n/**` and `apps/web/tests/**` / `apps/web/tests/browser/**` (all removed in Task 8). Anything else: fix it the same way.

- [ ] **Step 5: Run the affected API spec**

Run: `rtk pnpm --dir apps/api exec cross-env NODE_OPTIONS=--experimental-vm-modules jest --config ./jest.config.ts test/localized-assessment-read.spec.ts`
Expected: PASS, or skipped if it needs `LCSP_TEST_LOCALIZATION_DATABASE_URL`; say which in the task report.

- [ ] **Step 6: Commit**

```bash
git add -A apps/api/test apps/web/src/public/assets/mocks
git commit -m "test: LCSP-428 move API fixtures and mocks to taxonomy V2"
```

---

### Task 8: Remove the manual review UI from the web app

**Files:**
- Delete: `apps/web/src/features/admin/components/organisms/rule-grouping-review.tsx`, `.../organisms/pending-rule-groupings.tsx`, `.../molecules/rule-grouping-assignment.tsx`, `apps/web/src/features/admin/schemas/rule-grouping.schema.ts`, `apps/web/src/features/admin/types/rule-grouping.types.ts`, `apps/web/src/lib/api/rule-grouping-queries.ts`, `apps/web/src/lib/server/rule-grouping-proxy.ts`, `apps/web/src/app/api/admin/compliance-rule-sets/groups/pending/route.ts`, `apps/web/src/app/api/admin/compliance-rule-sets/[ruleSetVersionId]/groups/[[...action]]/route.ts`, `apps/web/tests/rule-grouping-review.test.tsx`
- Modify: `apps/web/src/features/admin/components/organisms/compliance-rule-set-result-page.tsx:51,288`
- Modify: `apps/web/src/features/admin/components/organisms/compliance-rule-sets-page.tsx:27,281`
- Modify: `apps/web/src/lib/api/localization-admin-queries.ts:86-100`
- Modify: `apps/web/src/lib/server/fixtures/mock-upstream.ts:461-480`
- Modify: `apps/web/tests/browser/reviewed-workflows.fixture.jsx`, `apps/web/tests/browser/verify-reviewed-workflows.mjs`
- Modify: `tests/e2e/admin/admin-m19-preparation-lifecycle.spec.ts:83,229`, `tests/e2e/fixtures/billing-api-fixture.mjs:106`, `tests/e2e/fixtures/legal-rule-catalog-fixture.mjs:54`
- Modify: `packages/i18n/src/locales/vi/pages.ts`, `packages/i18n/src/locales/en/pages.ts`, `packages/i18n/src/types.ts` (remove the `ruleGrouping` block)

- [ ] **Step 1: Delete the review feature files**

```bash
rtk git rm apps/web/src/features/admin/components/organisms/rule-grouping-review.tsx \
  apps/web/src/features/admin/components/organisms/pending-rule-groupings.tsx \
  apps/web/src/features/admin/components/molecules/rule-grouping-assignment.tsx \
  apps/web/src/features/admin/schemas/rule-grouping.schema.ts \
  apps/web/src/features/admin/types/rule-grouping.types.ts \
  apps/web/src/lib/api/rule-grouping-queries.ts \
  apps/web/src/lib/server/rule-grouping-proxy.ts \
  "apps/web/src/app/api/admin/compliance-rule-sets/groups/pending/route.ts" \
  "apps/web/src/app/api/admin/compliance-rule-sets/[ruleSetVersionId]/groups/[[...action]]/route.ts" \
  apps/web/tests/rule-grouping-review.test.tsx
```

- [ ] **Step 2: Remove the call sites**

In `compliance-rule-set-result-page.tsx` delete the import line `import { RuleGroupingReview } from "./rule-grouping-review";` and the JSX line `<RuleGroupingReview ruleSetVersionId={ruleSetVersionId} />` (keep the `<LocalizationScopeReview scopeId={ruleSetVersionId} />` below it — it already shows localization status).

In `compliance-rule-sets-page.tsx` delete `import { PendingRuleGroupings } from "./pending-rule-groupings";` and the JSX line `<PendingRuleGroupings />` (keep `<LocalizationOperationsQueue />` in the governance panel).

In `localization-admin-queries.ts` replace the `invalidate` helper and its JSDoc (lines 86-100) with:

```ts
  /**
   * Business purpose: Refresh localization backlog and scope queue caches after an acknowledged review mutation.
   *
   * Business rules:
   * - Invalidate the admin-localization prefix, which covers every scope queue and backlog.
   *
   * Execution flow:
   * 1. Trigger the React Query invalidation.
   *
   * Failure cases:
   * - Invalidation errors propagate through React Query.
   *
   * Side effects:
   * - Marks matching queries stale and triggers active refetches.
   */
  const invalidate = () =>
    client.invalidateQueries({ queryKey: ["admin-localization"] });
```

If `scopeId` becomes unused in that hook after this edit, keep it (it still builds `root` and the queue key).

- [ ] **Step 3: Remove the mock-upstream handlers**

In `apps/web/src/lib/server/fixtures/mock-upstream.ts` delete the three blocks for `pathname === "/admin/compliance-rule-sets/groups/pending"`, `pathname.includes("/groups/proposal")` and `pathname.includes("/groups")` (lines 461-480).

- [ ] **Step 4: Remove grouping from the browser fixture and verifier**

In `reviewed-workflows.fixture.jsx`: delete the import of `RuleGroupingReview`; replace `const id = grouping.proposal.ruleSetVersionId;` with `const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";`; delete `let ledger = grouping.ledger;` and the whole `if (url.includes("/groups")) { ... }` branch in the fetch stub (the `/proposal` and POST handling); and change the final fallback render from `<RuleGroupingReview ruleSetVersionId={id} />` to `<LocalizationOperationsQueue />` (the `/localization` and `/pagination` routes already render it, so make the `else` branch the same component). Keep the `grouping` import — it still supplies `localizationQueue`, `localizationBacklog` and `ruleCatalog`.

In `verify-reviewed-workflows.mjs`: delete the grouping scenario (the block starting at `await page.goto(`${origin}/grouping`)` through the "Mobile grouping overflows" check, around lines 59-90) and the result keys `groupingSubmission: true` and its siblings that only that scenario sets (around lines 238-245; keep `groupedCatalogEN_VI_EN`, which checks the customer catalog). Run `rtk rg "grouping|groups" apps/web/tests/browser/verify-reviewed-workflows.mjs` afterwards and make sure no reference to the removed scenario remains.

- [ ] **Step 5: Remove the e2e route mocks**

In `tests/e2e/admin/admin-m19-preparation-lifecycle.spec.ts` delete the two `await page.route("**/api/admin/compliance-rule-sets/groups/pending", ...)` statements (lines ~83 and ~229, each is one `page.route(...)` call through its closing `);`). In `tests/e2e/fixtures/billing-api-fixture.mjs` and `tests/e2e/fixtures/legal-rule-catalog-fixture.mjs` delete the branch/entry that answers `/admin/compliance-rule-sets/groups/pending` (lines ~106 and ~54); if it is one case of an `if/else` chain or array, keep the rest intact.

- [ ] **Step 6: Remove the `ruleGrouping` i18n block**

Run from the repo root:

```bash
rtk node -e '
const fs = require("node:fs");
for (const file of ["packages/i18n/src/locales/vi/pages.ts", "packages/i18n/src/locales/en/pages.ts", "packages/i18n/src/types.ts"]) {
  const text = fs.readFileSync(file, "utf8");
  const start = text.indexOf("  ruleGrouping: {");
  if (start < 0) throw new Error("ruleGrouping block not found in " + file);
  let depth = 0, i = text.indexOf("{", start);
  for (; i < text.length; i++) {
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) break;
  }
  const end = text.indexOf("\n", i) + 1;
  fs.writeFileSync(file, text.slice(0, start) + text.slice(end));
  console.log(file, "removed", text.slice(start, end).split("\n").length - 1, "lines");
}
'
```

Expected: each file reports a removed block of roughly 40-50 lines. Then confirm the structure is intact: `rtk git diff packages/i18n` should show only the deleted block (for the `types.ts` interface, the block uses `;` or `,` endings — check the surrounding lines still parse).

- [ ] **Step 7: Type-check and search for leftovers**

Run: `rtk pnpm --dir apps/web exec tsc --noEmit`
Run: `rtk rg "ruleGrouping|RuleGrouping|rule-grouping|PendingRuleGroupings|groups/pending|admin-rule-grouping" apps/web packages/i18n tests --glob "!**/node_modules/**" --glob "!**/.next/**"`
Expected: tsc exits 0; the search matches only the mock file name `rule-grouping-review.json` (kept, it carries localization and catalog fixtures) and the two test files that import it (`localization-admin-bff.test.ts`, `reviewed-workflows.fixture.jsx`).

- [ ] **Step 8: Run the web checks**

Run: `rtk pnpm --dir packages/i18n test` (translation coverage/parity test, if the package defines one) and `rtk pnpm run test:web`
Expected: PASS. If the i18n parity test fails on a removed key, remove its remaining references.

- [ ] **Step 9: Commit**

```bash
git add -A apps/web packages/i18n tests
git commit -m "refactor: LCSP-428 remove the manual rule grouping review UI"
```

---

### Task 9: Contract cleanup

**Files:**
- Modify: `packages/contracts/src/assessment-domain/rule-groups.ts`
- Check: `packages/contracts/src/compliance-rule-set/scope-review.ts:25`

**Interfaces:**
- Removes: `submitRuleCatalogGroupsSchema`, `approveRuleCatalogGroupsSchema`, `SubmitRuleCatalogGroups`, `ruleGroupingProposalSchema`, `RuleGroupingProposal`, `pendingRuleGroupingSchema`.
- Keeps: `RULE_CATALOG_REVIEW_STATES`, `ruleCatalogGroupSchema`, `ruleCatalogMembershipSchema`, `ruleCatalogLedgerSchema`.

- [ ] **Step 1: Prove nothing consumes the schemas any more**

Run: `rtk rg "submitRuleCatalogGroupsSchema|approveRuleCatalogGroupsSchema|SubmitRuleCatalogGroups|ruleGroupingProposalSchema|RuleGroupingProposal|pendingRuleGroupingSchema" apps packages tests --glob "!**/node_modules/**" --glob "!**/dist/**"`
Expected: matches only inside `packages/contracts/src/assessment-domain/rule-groups.ts`.

- [ ] **Step 2: Delete them**

In `rule-groups.ts` delete the declarations of `submitRuleCatalogGroupsSchema`, `approveRuleCatalogGroupsSchema`, `SubmitRuleCatalogGroups`, `ruleGroupingProposalSchema`, `RuleGroupingProposal` and `pendingRuleGroupingSchema` (everything except the ids/version/`RULE_CATALOG_REVIEW_STATES`, `ruleCatalogGroupSchema`, `ruleCatalogMembershipSchema`, `ruleCatalogLedgerSchema`).

- [ ] **Step 3: Check `scope-review.ts`**

`preparationClaimStageDecisionSchema.grouping` still compiles because it only uses `RULE_CATALOG_GROUP_IDS`. Leave it unchanged (removing it would force fixture churn across scope-review callers for no behavior gain). Confirm with `rtk rg "grouping:" apps packages tests --glob "!**/node_modules/**" --glob "!**/dist/**" -l` that the list is unchanged from before the work.

- [ ] **Step 4: Rebuild and run contracts tests**

Run: `rtk pnpm run build:runtime-packages`
Run: `rtk pnpm --filter @lcsp/contracts test`
Expected: both succeed.

- [ ] **Step 5: Commit**

```bash
git add packages/contracts
git commit -m "refactor: LCSP-428 drop obsolete rule grouping review contracts"
```

---

### Task 10: Assign `mainGroup` to the 363 import rules

The data lives outside the repo, so the script and its output stay in `d:\Capstone\LCSP-import-work\`. Original files are untouched; output goes to `output-web-v5-portable-grouped`.

**Files:**
- Create: `d:\Capstone\LCSP-import-work\assign-main-groups.mjs`
- Create: `d:\Capstone\LCSP-import-work\main-group-overrides.json` (assessmentRuleId → V2 group; starts as `{}`)
- Create (output): `d:\Capstone\LCSP-import-work\output-web-v5-portable-grouped\*.json`

**Interfaces:**
- Consumes: the 18 `*.import.json` files plus `needs-review.json` in `output-web-v5-portable`.
- Produces: the same files with `mainGroup` on every `items[].assessmentRules[]`, validated by the real import schema.

- [ ] **Step 1: Write the classifier and writer**

```js
// d:\Capstone\LCSP-import-work\assign-main-groups.mjs
// Usage: node assign-main-groups.mjs [--report]
// Reads output-web-v5-portable, writes output-web-v5-portable-grouped with mainGroup on every Assessment Rule.
import fs from "node:fs";
import path from "node:path";

const SRC = "d:/Capstone/LCSP-import-work/output-web-v5-portable";
const DST = "d:/Capstone/LCSP-import-work/output-web-v5-portable-grouped";
const OVERRIDES = JSON.parse(
  fs.readFileSync("d:/Capstone/LCSP-import-work/main-group-overrides.json", "utf8"),
);

// First match wins. Patterns run on the lower-cased rule concept.
const RULES = [
  ["HUMAN_OVERSIGHT_INTERVENTION", /giám sát (và|,) ?can thiệp|can thiệp của con người|giám sát của con người|quyết định cuối cùng|giám sát vận hành|kiểm soát và can thiệp|giám sát, can thiệp|khả năng can thiệp/],
  ["USER_FACING_TRANSPARENCY", /nhãn|đánh dấu|dấu hiệu|dấu kỹ thuật|thổi phồng|thông báo tương tác với ai|nội dung do ai|nội dung công bố do ai|hệ thống ai.*(thông tin|thông báo)|thông tin về (mục đích|mục tiêu)|thông tin minh bạch|thông tin công khai và cảnh báo|thông tin, nhãn|thông báo và thông tin về hệ thống ai|công bố công cụ|độ rõ ràng/],
  ["INCIDENT_AND_BREACH_RESPONSE", /sự cố|vi phạm.*(chủ thể|thông báo)|thông báo vi phạm|lộ, mất|ứng cứu|khắc phục|mẫu số 08|quy trình phát hiện và báo cáo|quy trình xử lý vi phạm|tính chất vi phạm|thu hồi/],
  ["AI_RISK_MANAGEMENT_ASSURANCE", /rủi ro|đánh giá (lại )?sự phù hợp|kết quả đánh giá sự phù hợp|thử nghiệm|giới hạn thử|phân loại|vận hành trong phạm vi|đánh giá tác động|hồ sơ đánh giá|báo cáo đánh giá|đánh giá lại|kiểm soát thay đổi|thay đổi dữ liệu và kích hoạt|kiểm thử|kiểm chứng (an toàn|chất lượng)|kiểm tra, đánh giá an ninh|rà soát, kiểm tra an ninh|tiêu chí chất lượng|độ tin cậy của ai y tế|kiểm tra, giám sát phát triển|kế hoạch dự phòng|nơi triển khai ứng dụng ai/],
  ["AUDIT_TRACEABILITY_ACCOUNTABILITY", /nhật ký|lưu vết|truy vết|giải trình|phân định trách nhiệm|chủ thể chịu trách nhiệm|lưu trữ tài liệu|lưu giữ nhật ký|ghi nhận địa chỉ ip|hồ sơ chứng minh|bản ghi|lưu trữ bằng chứng|khiếu nại|tiếp nhận (phản ánh|khiếu)|đầu mối/],
  ["PROHIBITED_FUNCTIONS_CONTENT_SAFETY", /không có chức năng|không để lộ thông tin tài khoản|nội dung (xâm hại|gây nguy hại|vi phạm|liên quan đến trẻ)|trẻ em|gỡ bỏ|ngăn chặn.*(thông tin|nội dung|chia sẻ, xóa)|ngừng cung cấp dịch vụ|mạo danh|giả mạo|thiên lệch|kỳ thị|nhóm dễ bị tổn thương|dễ tiếp cận|đa dạng hóa|lạm dụng|phù hợp lứa tuổi|đạo đức|quyền con người|không vi phạm bản quyền|bản quyền|phản ánh|tài nguyên và môi trường|chính sách và quy trình|xác thực thông tin khi đăng ký|cảnh báo và hướng dẫn phòng ngừa|sản phẩm mật mã|bí mật nhà nước|kiểm soát nội dung|biện pháp phòng ngừa$|phương án xử lý tác động|xử lý thông tin vi phạm/],
  ["CONSENT_AND_NOTICE", /đồng ý|im lặng|thỏa thuận|thông báo (cho chủ thể|chủ thể|về hoạt động|dữ liệu thu thập|sử dụng vị trí|biện pháp giám sát|khi từ chối|cho bên yêu cầu)|thông tin về (các quyền|bên kiểm soát|loại dữ liệu)|ghi âm, ghi hình|công khai chính sách|nêu rõ|theo dõi vị trí|theo dõi định vị|không theo dõi|cookies|vị trí|giám sát người lao động/],
  ["DATA_SUBJECT_RIGHTS", /quyền (của )?chủ thể|quyền chủ thể|thực hiện quyền|xem và chỉnh sửa|chỉnh sửa|cung cấp dữ liệu cá nhân cho chủ thể|rút (lại )?đồng ý|hạn chế xử lý|thời hạn xử lý yêu cầu|xử lý yêu cầu|người đại diện|từ chối (chia sẻ|nhận quảng cáo)|ngừng nhận quảng cáo|kênh .*(thực hiện quyền|tiếp nhận)|xóa dữ liệu (theo yêu cầu|khi hết|người lao động|ứng viên)|thực hiện xóa|theo dõi thời hạn|gia hạn|quy trình và biểu mẫu|cơ chế truy cập|lựa chọn (không|từ chối|đồng ý)|tùy chọn|ẩn danh, xóa hồ sơ|không coi|truy cập, chỉnh sửa/],
  ["DATA_SHARING_AND_TRANSFER", /chuyển (dữ liệu|giao|xuyên)|xuyên biên giới|chia sẻ|cung cấp dữ liệu cho bên|công khai dữ liệu|dữ liệu (đã )?công khai|quảng cáo|mua, bán|tái bảo hiểm|sàn dữ liệu|bên khác|nguồn dữ liệu dùng|bên không liên quan|công bố thông tin riêng tư|trong luồng dữ liệu|nội bộ chia sẻ/],
  ["CYBERSECURITY_TECHNICAL_CONTROLS", /bảo mật|an ninh|an toàn (hệ thống|dữ liệu|hạ tầng)|mã hóa|mật mã|xác thực|phân quyền|phân cấp quyền|truy cập|mã độc|phần mềm độc hại|tấn công|xâm nhập|gián điệp|sao lưu|bí mật, toàn vẹn|bảo vệ|toàn vẹn|phòng chống|ngăn thu thập trái phép|ngăn chặn truy cập|lọc phần mềm|khả dụng|phòng ngừa|cảnh báo sớm|biện pháp kỹ thuật|giám sát an ninh|địa chỉ ip|kết nối, chuyển dữ liệu giám sát|không làm lộ thông tin bí mật/],
  ["DATA_MODEL_LIFECYCLE", /lưu (trữ|giữ)|thời hạn lưu|xóa|hủy|khử nhận dạng|tái nhận dạng|thu thập|tối thiểu|giới hạn|mục đích|phạm vi|chính xác|dữ liệu|nguồn gốc|căn cứ hợp pháp|quyền sử dụng/],
];

const classify = (concept) => {
  const lower = concept.toLowerCase();
  const hit = RULES.find(([, pattern]) => pattern.test(lower));
  return hit ? hit[0] : null;
};

fs.mkdirSync(DST, { recursive: true });
const report = {};
const unmatched = [];
for (const file of fs.readdirSync(SRC)) {
  const from = path.join(SRC, file);
  if (!file.endsWith(".import.json")) {
    fs.copyFileSync(from, path.join(DST, file));
    continue;
  }
  const doc = JSON.parse(fs.readFileSync(from, "utf8"));
  for (const item of doc.items)
    for (const rule of item.assessmentRules) {
      const group = OVERRIDES[rule.assessmentRuleId] ?? classify(rule.concept);
      if (!group) {
        unmatched.push(`${file} ${rule.assessmentRuleId} :: ${rule.concept}`);
        continue;
      }
      rule.mainGroup = group;
      (report[group] ??= []).push(`${rule.assessmentRuleId} :: ${rule.concept}`);
    }
  fs.writeFileSync(path.join(DST, file), JSON.stringify(doc, null, 2) + "\n");
}
if (unmatched.length) {
  console.error("UNASSIGNED RULES (add them to main-group-overrides.json):");
  console.error(unmatched.join("\n"));
  process.exitCode = 1;
}
for (const [group, rows] of Object.entries(report).sort())
  console.log(`${group}\t${rows.length}`);
if (process.argv.includes("--report"))
  for (const [group, rows] of Object.entries(report).sort())
    console.log(`\n## ${group} (${rows.length})\n${rows.join("\n")}`);
```

- [ ] **Step 2: Create an empty overrides file and run the first pass**

```bash
echo '{}' > d:/Capstone/LCSP-import-work/main-group-overrides.json
rtk node d:/Capstone/LCSP-import-work/assign-main-groups.mjs
```
Expected: a count per group summing to 363, and no `UNASSIGNED RULES` block. If the unassigned block lists rules, add each to `main-group-overrides.json` as `"<assessmentRuleId>": "<V2 group id>"` and re-run.

- [ ] **Step 3: Manually review every group**

Run: `rtk node d:/Capstone/LCSP-import-work/assign-main-groups.mjs --report > d:/Capstone/LCSP-import-work/main-group-report.txt`
Read the report group by group. For each rule whose concept does not belong in its group (for example a consent rule caught by the security pattern), add `"<assessmentRuleId>": "<correct V2 id>"` to `main-group-overrides.json`. Re-run Step 2's command after each batch of corrections. Judge by the concept and the rule's source article; when a concept straddles two groups, choose the group that names the obligation's main technical deliverable. Stop when every group's list reads coherently.

- [ ] **Step 4: Validate against the real import contract**

Run from the repo (the data directory is passed as an argument and never used as the working directory):

```bash
rtk pnpm --dir apps/api exec tsx -e '
import { readdirSync, readFileSync } from "node:fs";
import { assessmentRuleImportRequestSchema } from "@lcsp/contracts/legal-rule-catalog";
const dir = "d:/Capstone/LCSP-import-work/output-web-v5-portable-grouped";
let rules = 0, bad = 0;
for (const f of readdirSync(dir).filter((f) => f.endsWith(".import.json"))) {
  const doc = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
  const r = assessmentRuleImportRequestSchema.safeParse(doc);
  if (!r.success) { bad++; console.error(f, JSON.stringify(r.error.issues.slice(0, 3))); continue; }
  rules += r.data.items.reduce((n, i) => n + i.assessmentRules.length, 0);
}
console.log({ rules, filesWithErrors: bad });
if (bad || rules !== 363) process.exit(1);
'
```
Expected: `{ rules: 363, filesWithErrors: 0 }`. A failure listing a file that was already invalid before this work (check by running the same parse on the original directory with `mainGroup` removed from the schema in your head — i.e. the error is not about `mainGroup`) is reported to the user, not silently fixed.

- [ ] **Step 5: Confirm originals are untouched**

Run: `rtk ls -la d:/Capstone/LCSP-import-work/output-web-v5-portable | head -5` and verify the modified timestamps are still the original `Nov 30` dates. Report the per-group counts from Step 2 to the user.

---

### Task 11: Docs, amend the spec, and final gates

**Files:**
- Modify: `docs/superpowers/specs/2026-12-03-rule-main-group-in-import-design.md`
- Modify: `docs/architecture/lcsp-347-pm-blocking-review-design.md:82-84`

- [ ] **Step 1: Amend the spec to match what was built**

In the spec: (a) in section 2 replace "is part of the material key used by `isIdenticalCurrentResult`" with "is compared separately in `isIdenticalCurrentResult` (the scope key is unchanged so stored scope authorizations stay valid)"; (b) in section 3 delete "The activation audit event states that grouping was self-approved from import." and state instead that the membership row itself records the activating actor as submitter and approver and a fixed import rationale; (c) in section 4 replace the sentence about keeping the ledger endpoint "because the localization admin queries use it" with "kept as a read-only endpoint; the web no longer calls it, and the localization counts the removed page showed remain on `LocalizationScopeReview`"; (d) in section 5 add that the migration also relaxes the membership CHECK to allow `approvedBy = submittedBy`.

- [ ] **Step 2: Mark the older design superseded**

In `docs/architecture/lcsp-347-pm-blocking-review-design.md`, directly above the paragraph listing the six V1 group ids (line ~82), insert:

```md
> **Superseded (LCSP-428, 2026-12-03):** the six-group taxonomy and the two-person grouping review below were replaced by taxonomy `LCSP_RULE_THEMES_V2` (11 groups) declared per rule in the Assessment Rule import and self-approved at activation. See `docs/superpowers/specs/2026-12-03-rule-main-group-in-import-design.md`.
```

- [ ] **Step 3: Run the repository gates**

Run each and read the output (do not assume):

```bash
rtk pnpm run check:business-logic-docs
rtk pnpm run test:business-logic-docs
rtk pnpm run check:contracts
rtk pnpm run build:runtime-packages
rtk pnpm --dir apps/api exec tsc --noEmit -p tsconfig.json
rtk pnpm --dir apps/web exec tsc --noEmit
rtk pnpm --filter @lcsp/contracts test
rtk pnpm --dir apps/api run test:unit
rtk pnpm run test:web
rtk rg 'type [A-Za-z0-9_]+\s*=\s*"[^"]+"\s*\||^\s*\|\s*"[^"]+"|\benum\b' packages/contracts/src/assessment-domain packages/contracts/src/legal-rule-catalog apps/api/src/modules/compliance-rule-set apps/api/src/modules/legal-rule-catalog
```

Expected: every command exits 0; the final `rg` finds no new literal union or TS `enum`. Fix anything that fails and re-run that command. Skipped DB-backed tests (no `LCSP_TEST_*` database URL) are reported as skipped, not as passed.

- [ ] **Step 4: Refresh the knowledge graph**

Run: `rtk graphify update .`
Expected: completes without error (AST-only).

- [ ] **Step 5: Commit**

```bash
git add docs
git commit -m "docs: LCSP-428 record rule main group design changes"
```

---

## Self-Review

**Spec coverage**
- §1 taxonomy V2 → Task 1. §2 import contract (required `mainGroup`, stored with the rule, group-only change records a revision, optional on shared schema, version stays 1) → Tasks 2, 3. §3 activation creates APPROVED memberships, labels from config, actor/sources from rule, activating actor as submitter and approver, idempotent → Tasks 4, 5 (the audit-event sentence in the spec is amended in Task 11 because the membership row already records it). §4 removals (web, API, contracts) → Tasks 5, 8, 9. §5 migration (enum swap, mapping, label refresh, proposal drop, CHECK relax) → Task 6. §6 data → Task 10. §7 testing → tests inside each task plus Task 11 gates. Risks (digest change, self-approval, fix by re-import) are inherent to Tasks 2, 5, 10.
- Not covered by a DB-backed test: end-to-end activation writing memberships against PostgreSQL (the old integration spec was deleted in Task 7). Unit tests cover the materializer with a mocked client and the migration SQL by text consistency; Task 6 Step 6 adds a drift check when a shadow database exists. This is stated to the user in the handoff.

**Placeholder scan:** no TBD/TODO; every code step has code; the two judgement steps (Task 8 Steps 4-5 edits to browser/e2e scaffolding; Task 10 Step 3 manual review) give exact anchors and acceptance checks.

**Type consistency:** `RuleCatalogGroupId` (contracts type) vs Prisma enum of the same name are distinct; the materializer maps with `RuleCatalogGroupId[membership.groupId]` where the Prisma import is the enum and `membership.groupId` is the contracts union — they share member names. `GroupableRule`/`GroupMembershipRow`/`buildGroupMemberships`/`declaredMainGroup`/`actorsOfPropositions` are defined in Task 4 and used verbatim in Task 5. `materializeApprovedGroupMemberships(tx, ruleSetVersionId, actorId)` is the same signature in Tasks 5 and the activation edits.
