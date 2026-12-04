import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
// The DOM globals must exist before the UI primitives (base-ui dialog) are loaded, so this import stays first.
import { byText, click, render, settle } from "./support/dom.ts";
import React, { act } from "react";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  RULE_SET_DIFF_CHANGE_KINDS as K,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS,
  LEGAL_RULE_CATALOG_ERRORS,
  type LegalRuleActivationPreview,
} from "@lcsp/contracts/legal-rule-catalog";
import { legalRuleCatalogKey } from "../src/lib/api/legal-rule-catalog-queries.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { formatAppMessage, resolveAppMessage } from "../src/lib/i18n.ts";
import { LegalRuleCatalogWorkflow } from "../src/features/admin/components/organisms/legal-rule-catalog-workflow.tsx";
import { AssessmentRuleImportPanel } from "../src/features/admin/components/organisms/assessment-rule-import-panel.tsx";

setAppLocale("en");

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CATALOG = uuid(1);
const SOURCE = uuid(2);
const RULE = uuid(3);
const RESULT = uuid(4);
const REVISION = 7;
const COMMITTED_REVISION = 8;
const base = `/api/admin/legal-rule-catalog/${CATALOG}/assessment-rules`;

const clients: QueryClient[] = [];
/** One client per render; cleared after each test so the catalog's polling queries stop and the run can exit. */
function newClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return client;
}
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

type Call = { url: string; method: string; body: string | null };
type Route = (call: Call) => Response | Promise<Response>;

/** Routes fetch by "METHOD /path"; a route may return a never-settling promise to model a pending request. */
function installRoutes(routes: Record<string, Route>) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : null,
    };
    calls.push(call);
    const route = routes[`${call.method} ${call.url.split("?")[0]}`];
    return route
      ? route(call)
      : Response.json(
          { ok: false, problem: { code: "NOT_STUBBED", status: 404 } },
          { status: 404 },
        );
  }) as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}

const ok = (data: unknown) => () => Response.json({ ok: true, data });
const pending = () => new Promise<Response>(() => undefined);

// Entries must equal added + removed + changed (the contract refines on it), so the fixture lists one per removal.
const diff = (removed: number): RuleSetDiff => ({
  baseRuleSetVersionId: uuid(10),
  candidateRuleSetVersionId: uuid(11),
  added: 0,
  removed,
  changed: 0,
  unchanged: 2,
  overlap: 2,
  entries: Array.from({ length: removed }, (_, index) => ({
    assessmentRuleId: `rule-removed-${index}`,
    concept: `Removed concept ${index}`,
    kind: K.REMOVED,
    baseDigest: "b".repeat(64),
    candidateDigest: null,
  })),
});
const preview = (removed: number): LegalRuleActivationPreview => ({
  diff: diff(removed),
  activeRuleSetVersionId: uuid(10),
  removedCount: removed,
  requiresAcknowledgement: removed > 0,
});
const activationResult = {
  activationRecordId: uuid(20),
  ruleSetVersionId: uuid(21),
  version: "RS-2",
  assessmentRuleCount: 3,
  selectedResultCount: 1,
  previousActiveRuleSetVersionId: uuid(10),
  replayed: false,
};
const importResult = (dryRun: boolean) => ({
  catalogVersionId: CATALOG,
  catalogRevision: dryRun ? REVISION : COMMITTED_REVISION,
  legalSourceVersionId: SOURCE,
  dryRun,
  imported: [
    {
      ruleId: RULE,
      title: "Imported rule",
      resultId: dryRun ? null : RESULT,
      revision: 1,
      assessmentRuleCount: 3,
      replayed: false,
    },
  ],
  excludedItems: [],
});
const importDocument = JSON.stringify({
  schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  catalogVersionId: CATALOG,
  expectedCatalogRevision: REVISION,
  legalSourceVersionId: SOURCE,
  dryRun: true,
  items: [],
  excludedItems: [
    {
      ruleId: RULE,
      reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
      reason: "Context only.",
    },
  ],
});

function importRoute({ body }: Call) {
  const dryRun = JSON.parse(body ?? "{}").dryRun === true;
  return Response.json({ ok: true, data: importResult(dryRun) });
}

async function chooseFile() {
  const input = document.querySelector<HTMLInputElement>(
    "#assessment-rule-import-files",
  );
  assert.ok(input, "file input is rendered");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [{ name: "one.import.json", text: async () => importDocument }],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

const button = (text: string | RegExp) =>
  byText<HTMLButtonElement>(document.body, "button", text);
const acknowledgement = () =>
  document.querySelector<HTMLElement>('[data-testid="activation-ack-removals"]');

/** Drives the panel from file choice to the open activation confirmation step. */
async function openConfirmStep(client = newClient()) {
  render(
    <QueryClientProvider client={client}>
      <AssessmentRuleImportPanel
        catalogId={CATALOG}
        catalogRevision={REVISION}
        onClose={() => undefined}
      />
    </QueryClientProvider>,
  );
  await settle();
  await chooseFile();
  click(button("Check (dry run)"));
  await settle();
  click(button("Import"));
  await settle();
  click(button("Select all eligible"));
  await settle();
  click(button("Review activation"));
  await settle();
}

const confirm = () => button("Confirm activation");

test("import panel: Confirm stays disabled while the change preview is pending", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: pending,
  });
  try {
    await openConfirmStep();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.previewLoading"),
      ),
    );
    assert.equal(confirm()?.disabled, true);
    click(confirm());
    await settle();
    assert.equal(
      stub.calls.some((call) => call.url.endsWith("/activate")),
      false,
      "nothing is published while the preview is pending",
    );
  } finally {
    stub.restore();
  }
});

test("import panel: a failed preview keeps Confirm disabled and says so", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: () =>
      Response.json(
        { ok: false, problem: { code: "SERVER_BROKEN", status: 500 } },
        { status: 500 },
      ),
  });
  try {
    await openConfirmStep();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.previewError"),
      ),
    );
    assert.equal(confirm()?.disabled, true);
  } finally {
    stub.restore();
  }
});

test("import panel: removals need the tick before Confirm, and the tick is sent as acknowledgeRemovals", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(2)),
    [`POST ${base}/activate`]: ok(activationResult),
  });
  try {
    await openConfirmStep();
    const previewCall = stub.calls.find((call) =>
      call.url.endsWith("/activation-preview"),
    );
    assert.deepEqual(JSON.parse(previewCall?.body ?? "{}").results, [
      { ruleId: RULE, resultId: RESULT, revision: 1 },
    ]);
    assert.ok(acknowledgement(), "removal warning is shown");
    assert.equal(confirm()?.disabled, true, "locked until acknowledged");

    click(acknowledgement());
    await settle();
    assert.equal(confirm()?.disabled, false, "unlocked by the tick");

    click(confirm());
    await settle();
    const activateCalls = stub.calls.filter((call) =>
      call.url.endsWith("/activate"),
    );
    assert.equal(activateCalls.length, 1);
    const sent = JSON.parse(activateCalls[0].body ?? "{}");
    assert.equal(sent.acknowledgeRemovals, true);
    assert.equal(
      sent.expectedActiveRuleSetVersionId,
      preview(2).activeRuleSetVersionId,
      "the acknowledgement is pinned to the ACTIVE version the preview was computed against",
    );
    assert.equal(sent.expectedRevision, COMMITTED_REVISION);
  } finally {
    stub.restore();
  }
});

test("import panel: with no removals Confirm is enabled at once and no acknowledgeRemovals key is sent", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(0)),
    [`POST ${base}/activate`]: ok(activationResult),
  });
  try {
    await openConfirmStep();
    assert.equal(acknowledgement(), null, "no warning without removals");
    assert.equal(confirm()?.disabled, false);

    click(confirm());
    await settle();
    const activateCall = stub.calls.find((call) =>
      call.url.endsWith("/activate"),
    );
    assert.ok(activateCall);
    const sent = JSON.parse(activateCall.body ?? "{}");
    assert.equal(Object.hasOwn(sent, "acknowledgeRemovals"), false);
    assert.equal(
      Object.hasOwn(sent, "expectedActiveRuleSetVersionId"),
      false,
      "the pin is sent only together with an acknowledgement",
    );
  } finally {
    stub.restore();
  }
});

test("import panel: a re-read preview computed against another ACTIVE version voids the tick", async () => {
  let previews = 0;
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    // The first read is the version the Admin reviewed; the re-read sees a newer ACTIVE version.
    [`POST ${base}/activation-preview`]: () => {
      previews += 1;
      return Response.json({
        ok: true,
        data:
          previews === 1
            ? preview(2)
            : { ...preview(2), activeRuleSetVersionId: uuid(12) },
      });
    },
    [`POST ${base}/activate`]: () =>
      Response.json(
        {
          ok: false,
          problem: {
            code: LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED,
            status: 422,
          },
        },
        { status: 422 },
      ),
  });
  try {
    await openConfirmStep();
    click(acknowledgement());
    await settle();
    assert.equal(confirm()?.disabled, false);
    click(confirm());
    await settle();
    assert.equal(previews, 2, "the preview was re-read after the rejection");
    assert.equal(
      confirm()?.disabled,
      true,
      "the earlier tick does not carry over to the newer ACTIVE version",
    );
    assert.notEqual(acknowledgement()?.getAttribute("aria-checked"), "true");
  } finally {
    stub.restore();
  }
});

const zeroOverlapNote = () =>
  document.querySelector('[data-testid="diff-zero-overlap"]');

test("import panel: a preview sharing no rule identity with ACTIVE explains why every rule looks removed", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok({
      ...preview(2),
      diff: { ...diff(2), overlap: 0, unchanged: 0 },
    }),
  });
  try {
    await openConfirmStep();
    assert.ok(zeroOverlapNote(), "zero-overlap note is shown in the preview");
    assert.ok(
      (zeroOverlapNote()?.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.zeroOverlapNote"),
      ),
    );
  } finally {
    stub.restore();
  }
});

test("import panel: a preview that shares rules with ACTIVE shows no zero-overlap note", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(2)),
  });
  try {
    await openConfirmStep();
    assert.equal(zeroOverlapNote(), null);
  } finally {
    stub.restore();
  }
});

test("import panel: a tick does not survive cancelling and reopening the review", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(1)),
  });
  try {
    await openConfirmStep();
    click(acknowledgement());
    await settle();
    assert.equal(confirm()?.disabled, false);

    click(button("Cancel"));
    await settle();
    click(button("Review activation"));
    await settle();
    assert.ok(acknowledgement());
    assert.equal(confirm()?.disabled, true, "reopened review starts unacknowledged");
  } finally {
    stub.restore();
  }
});

const previewCalls = (calls: Call[]) =>
  calls.filter((call) => call.url.endsWith("/activation-preview")).length;

test("import panel: invalidating the catalog queries does not re-run the preview", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(0)),
  });
  try {
    const client = newClient();
    await openConfirmStep(client);
    assert.equal(previewCalls(stub.calls), 1);
    // A successful publish invalidates the catalog key; the lock-taking preview must not follow it.
    await act(async () => {
      await client.invalidateQueries({ queryKey: legalRuleCatalogKey });
    });
    await settle();
    assert.equal(previewCalls(stub.calls), 1);
  } finally {
    stub.restore();
  }
});

test("import panel: regaining window focus does not re-run the preview", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: ok(preview(0)),
  });
  try {
    await openConfirmStep();
    assert.equal(previewCalls(stub.calls), 1);
    await act(async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();
    assert.equal(previewCalls(stub.calls), 1);
  } finally {
    focusManager.setFocused(undefined);
    stub.restore();
  }
});

test("import panel: Confirm is disabled while a preview re-read is in flight and works again once it lands", async () => {
  let previews = 0;
  let land!: () => void;
  const landed = new Promise<void>((resolve) => {
    land = resolve;
  });
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    [`POST ${base}/activation-preview`]: async () => {
      previews += 1;
      if (previews > 1) await landed;
      return Response.json({ ok: true, data: preview(0) });
    },
    [`POST ${base}/activate`]: ok(activationResult),
  });
  try {
    const client = newClient();
    await openConfirmStep(client);
    assert.equal(confirm()?.disabled, false);
    await act(async () => {
      void client.refetchQueries({ queryKey: ["admin", "activation-preview"] });
    });
    await settle();
    assert.equal(previews, 2);
    assert.equal(
      confirm()?.disabled,
      true,
      "cached data must not enable Confirm while the re-read is running",
    );
    await act(async () => {
      land();
    });
    await settle();
    assert.equal(confirm()?.disabled, false, "the landed re-read is a SUCCESS state");
  } finally {
    stub.restore();
  }
});

test("import panel: a server rejection for missing acknowledgement shows its dedicated message", async () => {
  const stub = installRoutes({
    [`POST ${base}/import`]: importRoute,
    // The preview claims no removals, but the server disagrees at publication time.
    [`POST ${base}/activation-preview`]: ok(preview(0)),
    [`POST ${base}/activate`]: () =>
      Response.json(
        {
          ok: false,
          problem: {
            code: LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED,
            status: 422,
          },
        },
        { status: 422 },
      ),
  });
  try {
    await openConfirmStep();
    click(confirm());
    await settle();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.removalRejected"),
      ),
    );
    // The preview is re-read so the Admin can see the removals the server found.
    assert.equal(
      stub.calls.filter((call) => call.url.endsWith("/activation-preview"))
        .length,
      2,
    );
    assert.equal(
      confirm()?.disabled,
      false,
      "the intentional re-read ends in SUCCESS, so Confirm is usable again",
    );
  } finally {
    stub.restore();
  }
});

// ---------------------------------------------------------------------------------------------
// Catalog workflow (activation confirmation dialog)
// ---------------------------------------------------------------------------------------------

const catalogRoot = "/api/admin/legal-rule-catalog";
const catalogRevision = 5;
// The workflow can fetch rule pages only after the catalog's pinned source supplies a document.
const { versionDraft: sourceVersion } = JSON.parse(
  await readFile(new URL("../src/public/assets/mocks/legal-source-management.json", import.meta.url), "utf8"),
);
const preparedRule = {
  id: RULE,
  legalRuleId: "rule-1",
  title: "Prepared rule",
  description: "Prepared rule description",
  citationLocatorRefs: [],
  state: "PREPARED",
  ineligibleReason: null,
  lastResultId: RESULT,
  lastRunId: uuid(5),
  lastResultRevision: 1,
  lastOutcome: "SUCCEEDED",
  assessmentRuleCount: 3,
};
// The previews below are computed against ACTIVE version uuid(10), which is also what the history reports.
const activeRuleSetHistory = {
  preparation: {
    legalSourceVersionId: SOURCE,
    legalSourceVersion: "2026.10",
    activeRuleSetVersionId: uuid(10),
    canStart: true,
    canReplace: true,
    refusalReason: null,
    currentRun: null,
  },
  ruleSets: [
    {
      ruleSetVersionId: uuid(10),
      version: "RS-1",
      legalSourceVersionId: SOURCE,
      legalSourceVersion: "2026.10",
      ruleSetDigest: "a".repeat(64),
      lifecycleState: "ACTIVE",
      activatedAt: "2026-11-24T00:00:00.000Z",
      supersededAt: null,
      createdAt: "2026-11-24T00:00:00.000Z",
      legalRequirementCount: 2,
      assessmentRuleCount: 2,
    },
  ],
  preparations: [],
};

/** Serves the rule page for whatever page/limit the client asks for, as the real list endpoint does. */
function rulePage({ url }: Call) {
  const params = new URL(url, "http://localhost").searchParams;
  return Response.json({
    ok: true,
    data: {
      catalogVersionId: CATALOG,
      catalogVersion: "v1",
      catalogRevision,
      legalSourceVersionId: SOURCE,
      total: 1,
      eligibleTotal: 1,
      page: Number(params.get("page") ?? 1),
      limit: Number(params.get("limit") ?? 50),
      items: [preparedRule],
    },
  });
}

const workflowRoutes = (extra: Record<string, Route>) => ({
  [`GET /api/admin/legal-source-versions/${SOURCE}`]: ok({
    ...sourceVersion,
    id: SOURCE,
    documents: [sourceVersion.documents[2]],
  }),
  [`GET ${catalogRoot}`]: ok([
    {
      id: CATALOG,
      version: "v1",
      revision: catalogRevision,
      legalSourceVersionId: SOURCE,
    },
  ]),
  [`GET ${catalogRoot}/${CATALOG}/rules`]: rulePage,
  "GET /api/admin/compliance-rule-sets": ok(activeRuleSetHistory),
  ...extra,
});

/** Opens the workflow, selects the prepared rule for activation and opens the confirmation dialog. */
async function openWorkflowConfirmation() {
  const client = newClient();
  render(
    <QueryClientProvider client={client}>
      <LegalRuleCatalogWorkflow sourceId={SOURCE} />
    </QueryClientProvider>,
  );
  await settle();
  click(button("Choose prepared rules to activate"));
  await settle();
  click(button("Select all matching eligible rules"));
  await settle();
  click(button("Activate selected Assessment Rules"));
  await settle();
}

const dialogButton = (text: string | RegExp) =>
  byText<HTMLButtonElement>(
    document.querySelector('[role="dialog"]') ?? document.body,
    "button",
    text,
  );
const workflowConfirm = () =>
  dialogButton("Activate selected Assessment Rules");
const workflowBase = `${catalogRoot}/${CATALOG}/assessment-rules`;

test("catalog workflow: Confirm stays disabled while the change preview is pending", async () => {
  const stub = installRoutes(
    workflowRoutes({ [`POST ${workflowBase}/activation-preview`]: pending }),
  );
  try {
    await openWorkflowConfirmation();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.previewLoading"),
      ),
    );
    assert.equal(workflowConfirm()?.disabled, true);
    click(workflowConfirm());
    await settle();
    assert.equal(
      stub.calls.some((call) => call.url.endsWith("/activate")),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("catalog workflow: removals need the tick before Confirm, and the tick is sent as acknowledgeRemovals", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: ok(preview(2)),
      [`POST ${workflowBase}/activate`]: ok(activationResult),
    }),
  );
  try {
    await openWorkflowConfirmation();
    const previewCall = stub.calls.find((call) =>
      call.url.endsWith("/activation-preview"),
    );
    const previewBody = JSON.parse(previewCall?.body ?? "{}");
    assert.equal(previewBody.expectedRevision, catalogRevision);
    assert.deepEqual(previewBody.results, [
      { ruleId: RULE, resultId: RESULT, revision: 1 },
    ]);
    assert.ok(acknowledgement(), "removal warning is shown");
    assert.equal(workflowConfirm()?.disabled, true, "locked until acknowledged");

    click(acknowledgement());
    await settle();
    assert.equal(workflowConfirm()?.disabled, false, "unlocked by the tick");

    click(workflowConfirm());
    await settle();
    const activateCalls = stub.calls.filter((call) =>
      call.url.endsWith("/activate"),
    );
    assert.equal(activateCalls.length, 1);
    const sent = JSON.parse(activateCalls[0].body ?? "{}");
    assert.equal(sent.acknowledgeRemovals, true);
    assert.equal(
      sent.expectedActiveRuleSetVersionId,
      preview(2).activeRuleSetVersionId,
    );
    assert.equal(sent.expectedRevision, catalogRevision);
    assert.notEqual(
      sent.idempotencyKey,
      previewBody.idempotencyKey,
      "the publish key is not the throwaway preview key",
    );
  } finally {
    stub.restore();
  }
});

test("catalog workflow: with no removals Confirm is enabled at once and no acknowledgeRemovals key is sent", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: ok(preview(0)),
      [`POST ${workflowBase}/activate`]: ok(activationResult),
    }),
  );
  try {
    await openWorkflowConfirmation();
    assert.equal(acknowledgement(), null);
    assert.equal(workflowConfirm()?.disabled, false);
    click(workflowConfirm());
    await settle();
    const activateCall = stub.calls.find((call) =>
      call.url.endsWith("/activate"),
    );
    assert.ok(activateCall);
    const sent = JSON.parse(activateCall.body ?? "{}");
    assert.equal(Object.hasOwn(sent, "acknowledgeRemovals"), false);
    assert.equal(Object.hasOwn(sent, "expectedActiveRuleSetVersionId"), false);
  } finally {
    stub.restore();
  }
});

test("catalog workflow: a preview computed against a different ACTIVE version than the pinned one counts as drift", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: ok({
        ...preview(2),
        activeRuleSetVersionId: uuid(12),
      }),
      [`POST ${workflowBase}/activate`]: ok(activationResult),
    }),
  );
  try {
    await openWorkflowConfirmation();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage(
          "pages.legalRuleCatalog.workflowStaleActivationNotice" as never,
        ),
      ),
    );
    click(acknowledgement());
    await settle();
    assert.equal(workflowConfirm()?.disabled, true, "drift keeps Confirm closed");
    assert.equal(
      stub.calls.some((call) => call.url.endsWith("/activate")),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("catalog workflow: a tick does not survive cancelling and reopening the confirmation", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: ok(preview(1)),
    }),
  );
  try {
    await openWorkflowConfirmation();
    click(acknowledgement());
    await settle();
    assert.equal(workflowConfirm()?.disabled, false);

    click(dialogButton("Cancel"));
    await settle();
    // Cancelling drops the pinned snapshot but keeps the selection, so the review can be reopened.
    click(button("Activate selected Assessment Rules"));
    await settle();
    assert.ok(acknowledgement());
    assert.equal(
      workflowConfirm()?.disabled,
      true,
      "reopened dialog starts unacknowledged",
    );
  } finally {
    stub.restore();
  }
});

test("catalog workflow: a failed preview keeps Confirm disabled and says so", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: () =>
        Response.json(
          { ok: false, problem: { code: "SERVER_BROKEN", status: 500 } },
          { status: 500 },
        ),
    }),
  );
  try {
    await openWorkflowConfirmation();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.previewError"),
      ),
    );
    assert.equal(workflowConfirm()?.disabled, true);
  } finally {
    stub.restore();
  }
});

test("catalog workflow: a server rejection for missing acknowledgement shows its dedicated message", async () => {
  const stub = installRoutes(
    workflowRoutes({
      [`POST ${workflowBase}/activation-preview`]: ok(preview(0)),
      [`POST ${workflowBase}/activate`]: () =>
        Response.json(
          {
            ok: false,
            problem: {
              code: LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED,
              status: 422,
            },
          },
          { status: 422 },
        ),
    }),
  );
  try {
    await openWorkflowConfirmation();
    click(workflowConfirm());
    await settle();
    assert.ok(
      (document.body.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.removalRejected"),
      ),
    );
    assert.equal(
      stub.calls.filter((call) => call.url.endsWith("/activation-preview"))
        .length,
      2,
      "the preview is re-read after the guard rejection",
    );
  } finally {
    stub.restore();
  }
});

// ---------------------------------------------------------------------------------------------
// Catalog workflow: "Start from current ACTIVE rules"
// ---------------------------------------------------------------------------------------------

const RULE_B = uuid(31);
const RESULT_B = uuid(32);
const secondRule = {
  ...preparedRule,
  id: RULE_B,
  legalRuleId: "rule-2",
  title: "Second prepared rule",
  lastResultId: RESULT_B,
};
const baselineRoute = `GET ${workflowBase}/active-baseline`;
const baselineItem = (
  status: "CURRENT" | "STALE" | "MISSING",
  ruleId: string | null,
  resultId: string | null,
  revision: number | null,
) => ({ ruleId, legalRuleId: "rule", status, resultId, revision });
const baseline = (items: unknown[]) => ({
  activeRuleSetVersionId: uuid(10),
  items,
});

/** Serves both prepared rules so the candidate read can match baseline items against the catalog. */
function twoRulePage({ url }: Call) {
  const params = new URL(url, "http://localhost").searchParams;
  return Response.json({
    ok: true,
    data: {
      catalogVersionId: CATALOG,
      catalogVersion: "v1",
      catalogRevision,
      legalSourceVersionId: SOURCE,
      total: 2,
      eligibleTotal: 2,
      page: Number(params.get("page") ?? 1),
      limit: Number(params.get("limit") ?? 50),
      items: [preparedRule, secondRule],
    },
  });
}

const baselineWorkflowRoutes = (extra: Record<string, Route>) =>
  workflowRoutes({
    [`GET ${catalogRoot}/${CATALOG}/rules`]: twoRulePage,
    [`POST ${workflowBase}/activation-preview`]: ok(preview(0)),
    ...extra,
  });

async function openActivationMode() {
  const client = newClient();
  render(
    <QueryClientProvider client={client}>
      <LegalRuleCatalogWorkflow sourceId={SOURCE} />
    </QueryClientProvider>,
  );
  await settle();
  click(button("Choose prepared rules to activate"));
  await settle();
}

const startFromActive = () =>
  document.querySelector<HTMLButtonElement>(
    '[data-testid="activation-start-from-active"]',
  );
const bodyText = () => document.body.textContent ?? "";
// Exact count match: the count must not be followed by another digit, so 1 cannot match 10.
const selectedForActivation = (count: number) =>
  new RegExp(
    `${resolveAppMessage("pages.legalRuleCatalog.activationSelectedCount" as never)}: ${count}(?!\\d)`,
  ).test(bodyText());

/** Opens the review and returns the result identities the preview call was pinned to. */
async function previewedResults(calls: Call[]) {
  click(button("Activate selected Assessment Rules"));
  await settle();
  const previewCall = calls.find((call) =>
    call.url.endsWith("/activation-preview"),
  );
  return JSON.parse(previewCall?.body ?? "{}").results;
}

test("start from active: only the CURRENT rule is selected and the applied notice counts selected and skipped", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({
      [baselineRoute]: ok(
        baseline([
          baselineItem("CURRENT", RULE, RESULT, 1),
          baselineItem("STALE", RULE_B, uuid(33), 1),
        ]),
      ),
    }),
  );
  try {
    await openActivationMode();
    click(startFromActive());
    await settle();
    assert.ok(selectedForActivation(1), "exactly one rule is selected");
    assert.ok(
      bodyText().includes(
        formatAppMessage("pages.complianceRuleSets.diff.baselineApplied", {
          selected: 1,
          skipped: 1,
        }),
      ),
    );
    assert.deepEqual(await previewedResults(stub.calls), [
      { ruleId: RULE, resultId: RESULT, revision: 1 },
    ]);
    assert.equal(
      stub.calls.some((call) => call.url.endsWith("/activate")),
      false,
      "starting from the ACTIVE rules never publishes",
    );
  } finally {
    stub.restore();
  }
});

test("start from active: an empty baseline shows the unavailable notice and keeps the current selection", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({ [baselineRoute]: ok(baseline([])) }),
  );
  try {
    await openActivationMode();
    click(button("Select all matching eligible rules"));
    await settle();
    assert.ok(selectedForActivation(2));
    click(startFromActive());
    await settle();
    assert.ok(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineUnavailable"),
      ),
    );
    assert.ok(selectedForActivation(2), "the existing selection is unchanged");
  } finally {
    stub.restore();
  }
});

test("start from active: a CURRENT rule whose catalog result changed is not selected", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({
      [baselineRoute]: ok(
        baseline([baselineItem("CURRENT", RULE, RESULT, 2)]),
      ),
    }),
  );
  try {
    await openActivationMode();
    click(startFromActive());
    await settle();
    assert.ok(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineNoneCarried"),
      ),
      "the baseline has items, none of which can be carried over",
    );
    assert.equal(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineUnavailable"),
      ),
      false,
    );
    assert.equal(selectedForActivation(0), false);
    assert.equal(
      button("Activate selected Assessment Rules")?.disabled,
      true,
      "nothing was selected",
    );
  } finally {
    stub.restore();
  }
});

test("start from active: a baseline of only STALE and MISSING rules says none can be carried over, not that there is no history", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({
      [baselineRoute]: ok(
        baseline([
          baselineItem("STALE", RULE, uuid(33), 1),
          baselineItem("MISSING", null, null, null),
        ]),
      ),
    }),
  );
  try {
    await openActivationMode();
    click(startFromActive());
    await settle();
    assert.ok(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineNoneCarried"),
      ),
    );
    assert.equal(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineUnavailable"),
      ),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("start from active: a failed baseline request leaves the selection untouched", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({
      [baselineRoute]: () =>
        Response.json(
          { ok: false, problem: { code: "SERVER_BROKEN", status: 500 } },
          { status: 500 },
        ),
    }),
  );
  try {
    await openActivationMode();
    click(button("Select all matching eligible rules"));
    await settle();
    click(startFromActive());
    await settle();
    assert.ok(selectedForActivation(2), "the existing selection is untouched");
    assert.ok(
      bodyText().includes(
        resolveAppMessage("pages.legalRuleCatalog.error" as never),
      ),
      "the generic request-error alert is shown",
    );
    assert.equal(
      bodyText().includes(
        resolveAppMessage("pages.complianceRuleSets.diff.baselineUnavailable"),
      ),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("start from active: the button is offered only in activation selection mode and is disabled while the baseline loads", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({ [baselineRoute]: pending }),
  );
  try {
    const client = newClient();
    render(
      <QueryClientProvider client={client}>
        <LegalRuleCatalogWorkflow sourceId={SOURCE} />
      </QueryClientProvider>,
    );
    await settle();
    assert.equal(startFromActive(), null, "hidden outside activation mode");
    click(button("Choose prepared rules to activate"));
    await settle();
    assert.equal(startFromActive()?.disabled, false);
    click(startFromActive());
    await settle();
    assert.equal(startFromActive()?.disabled, true, "disabled while pending");
  } finally {
    stub.restore();
  }
});

test("start from active: with two CURRENT rules only the one still matching the catalog is selected", async () => {
  const stub = installRoutes(
    baselineWorkflowRoutes({
      [baselineRoute]: ok(
        baseline([
          baselineItem("CURRENT", RULE, RESULT, 1),
          // The catalog's result for this rule is revision 1, so this one has been re-prepared since.
          baselineItem("CURRENT", RULE_B, RESULT_B, 2),
        ]),
      ),
    }),
  );
  try {
    await openActivationMode();
    click(startFromActive());
    await settle();
    assert.ok(selectedForActivation(1));
    assert.ok(
      bodyText().includes(
        formatAppMessage("pages.complianceRuleSets.diff.baselineApplied", {
          selected: 1,
          skipped: 1,
        }),
      ),
    );
    assert.deepEqual(await previewedResults(stub.calls), [
      { ruleId: RULE, resultId: RESULT, revision: 1 },
    ]);
  } finally {
    stub.restore();
  }
});
