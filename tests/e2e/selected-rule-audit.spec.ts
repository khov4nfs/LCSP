import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";
import { ASSESSMENT_RUNTIME_CONTROL_STATES } from "@lcsp/contracts/evidence";

const mock = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../../apps/web/src/public/assets/mocks/${name}.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
const catalog = mock("selected-rule-audit-catalog");
const queued = mock("selected-rule-audit-request");
const ready = mock("selected-rule-audit-ready-request");
const initialDetail = mock("selected-rule-audit-detail");
const readyDetail = mock("selected-rule-audit-ready-detail");
const readyEvents = mock("selected-rule-audit-ready-events");
const partialExport = mock("selected-rule-audit-partial-export");
const provenance = mock("selected-rule-audit-provenance");
const id = catalog.assessmentId as string;

async function openSelectedAudit(
  page: Page,
  findings?: { detail: typeof readyDetail; catalog: typeof catalog },
) {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error("Playwright baseURL is required");
  await page.context().addCookies([
    {
      name: "lcsp_session",
      value: "billing-e2e-customer",
      url: baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  const sent: unknown[] = [];
  const currentCatalog = findings?.catalog ?? catalog;
  let accepted = Boolean(findings);
  let resultReady = Boolean(findings);
  await page.route(`**/api/assessments/${id}**`, async (route) => {
    const url = new URL(route.request().url());
    const suffix = url.pathname.slice(`/api/assessments/${id}`.length);
    let data: unknown;
    if (suffix === "" || suffix === "/")
      data = resultReady ? (findings?.detail ?? readyDetail) : initialDetail;
    else if (suffix === "/rules")
      data = {
        ...currentCatalog,
        latestRequestId: accepted ? queued.requestId : null,
        latestRequestStatus: accepted
          ? resultReady
            ? "RUNNING"
            : "QUEUED"
          : null,
        auditRevision: accepted ? 1 : 0,
        rules: resultReady
          ? currentCatalog.rules.map((rule: { assessmentRuleId: string }) => {
              const state = ready.rules.find(
                (item: { assessmentRuleId: string }) =>
                  item.assessmentRuleId === rule.assessmentRuleId,
              );
              return state
                ? {
                    ...rule,
                    progress: state.progress,
                    decisionId: state.decisionId,
                  }
                : rule;
            })
          : currentCatalog.rules,
      };
    else if (suffix === "/rule-audits" && route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      sent.push(body);
      accepted = true;
      data = {
        ...queued,
        requested: body.rules.length,
        notRequested: 20 - body.rules.length,
        rules: body.rules.map(
          (
            rule: { assessmentRuleId: string; assessmentRuleVersion: string },
            ordinal: number,
          ) => ({ ...rule, ordinal, progress: "QUEUED", decisionId: null }),
        ),
      };
    } else if (suffix === `/rule-audits/${queued.requestId}`)
      data = resultReady ? ready : queued;
    else if (
      suffix === `/rule-audits/${queued.requestId}/exports` &&
      route.request().method() === "POST"
    )
      data = {
        exportId: partialExport.exportId,
        requestId: queued.requestId,
        contentSha256: "b".repeat(64),
        createdAt: partialExport.exportedAt,
      };
    else if (
      suffix ===
      `/rule-audits/${queued.requestId}/exports/${partialExport.exportId}/download`
    ) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        headers: {
          "content-disposition": `attachment; filename="rule-audit-${partialExport.exportId}.json"`,
        },
        body: JSON.stringify(partialExport),
      });
      return;
    } else if (suffix === "/events")
      data = resultReady
        ? readyEvents
        : {
            assessmentId: id,
            events: [],
            hasMore: false,
            nextAfterSequence: null,
          };
    else if (suffix === "/runtime/control")
      data = {
        state: ASSESSMENT_RUNTIME_CONTROL_STATES.running,
        targetRunId: initialDetail.runtime.currentExecutionId,
        requestId: null,
      };
    else if (suffix === "/provenance") data = provenance;
    else if (suffix === "/human-requests")
      data = { caseRevision: 1, requests: [] };
    else if (suffix === "/repository-setup")
      data = {
        assessmentId: id,
        lifecycle: initialDetail.lifecycle,
        connection: null,
        snapshot: null,
        scanJob: null,
      };
    else return route.continue();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, data }),
    });
  });
  // Open the requested surface directly so saved findings can be verified without submitting an audit.
  await page.goto(`/assessments/${id}?view=${findings ? "findings" : "select"}`);
  if (!findings) {
    await expect(page.locator('[data-slot="rule-audit-picker"]')).toBeVisible();
  }
  return {
    sent,
    showResult: () => {
      resultReady = true;
    },
  };
}

test("workspace runtime events refresh active controls while the rule picker is open", async ({
  page,
}) => {
  const warnings: string[] = [];
  let controlReads = 0;
  page.on("console", (message) => {
    if (
      message
        .text()
        .includes("Attempted to invoke queryFn when set to skipToken")
    ) {
      warnings.push(message.text());
    }
  });
  page.on("response", (response) => {
    if (
      new URL(response.url()).pathname ===
        `/api/assessments/${id}/runtime/control` &&
      response.ok()
    ) {
      controlReads += 1;
    }
  });

  // Hold the first workspace event until both the picker and the active controls have mounted.
  let emit = () => {};
  const eventReady = new Promise<void>((resolve) => {
    emit = resolve;
  });
  await page.route("**/api/workspace/runtime-events", async (route) => {
    await eventReady;
    const snapshot = {
      emitted_at: initialDetail.runtime.updatedAt,
      canonical_assessments: [
        {
          assessmentId: id,
          lifecycle: initialDetail.lifecycle,
          runtime: { ...initialDetail.runtime, checkpointId: null },
        },
      ],
      canonical_events: [],
    };
    await route.fulfill({
      contentType: "text/event-stream",
      body: `event: workspace.runtime\ndata: ${JSON.stringify(snapshot)}\n\n`,
    });
  });

  try {
    await openSelectedAudit(page);
    await expect.poll(() => controlReads).toBeGreaterThan(0);
    const previousReads = controlReads;
    emit();
    await expect.poll(() => controlReads).toBeGreaterThan(previousReads);
    expect(warnings).toEqual([]);
  } finally {
    emit();
  }
});

test("customer can submit the pinned rules without translations", async ({
  page,
}) => {
  // The fixture has no translation state; selection must still reach the API.
  const state = await openSelectedAudit(page);
  const start = page.getByRole("button", { name: "Run selected rules" });
  await expect(start).toBeDisabled();
  await page.getByRole("checkbox", { name: "Select all matching" }).click();
  await expect(page.getByText("20 of 20 selected")).toBeVisible();
  await expect(start).toBeEnabled();
  await start.click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(
    (
      state.sent[0] as {
        rules: Array<{
          assessmentRuleId: string;
          assessmentRuleVersion: string;
        }>;
      }
    ).rules,
  ).toEqual(
    catalog.rules.map(
      ({
        assessmentRuleId,
        assessmentRuleVersion,
      }: {
        assessmentRuleId: string;
        assessmentRuleVersion: string;
      }) => ({ assessmentRuleId, assessmentRuleVersion }),
    ),
  );
});

test("customer chooses Rule 3 from twenty without an implicit full audit", async ({
  page,
}) => {
  const state = await openSelectedAudit(page);
  await expect(
    page.getByRole("button", { name: "Run selected rules" }),
  ).toBeDisabled();
  await expect(page.locator('[data-rule-id^="Rule-"]')).toHaveCount(20);
  await page.getByRole("checkbox", { name: "Select all matching" }).click();
  await expect(page.getByText("20 of 20 selected")).toBeVisible();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await page.getByRole("checkbox", { name: "Rule 3 (Rule-3)" }).click();
  await page.getByRole("button", { name: "Run selected rules" }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  expect(
    (state.sent[0] as { rules: Array<{ assessmentRuleId: string }> }).rules.map(
      (rule) => rule.assessmentRuleId,
    ),
  ).toEqual(["Rule-3"]);
});

test("Rule 3 result stays available while Rule 9 is investigating after reload", async ({
  page,
}) => {
  const state = await openSelectedAudit(page);
  await page.getByRole("checkbox", { name: "Rule 3 (Rule-3)" }).click();
  await page.getByRole("checkbox", { name: "Rule 9 (Rule-9)" }).click();
  await page.getByRole("button", { name: "Run selected rules" }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  state.showResult();
  await page.reload();
  await page.getByRole("tab", { name: "View progress" }).click();

  const progress = page.getByRole("region", { name: "Audit progress" });
  await expect(progress.getByRole("status")).toContainText("Ready: 1");
  await expect(progress.getByRole("status")).toContainText("Running: 1");
  const readyRule = progress
    .getByRole("listitem")
    .filter({ hasText: "Rule 3" });
  const runningRule = progress
    .getByRole("listitem")
    .filter({ hasText: "Rule 9" });
  await expect(runningRule).toContainText("Running");
  await expect(
    runningRule.getByRole("button", { name: "Review result" }),
  ).toHaveCount(0);
  await readyRule.getByRole("button", { name: "Review result" }).click();
  await expect(
    page.locator('[data-decision-id="66666666-6666-4666-8666-666666666666"]'),
  ).toBeVisible();
});

test("Findings groups saved results by provision and localizes a not-applicable verdict", async ({ page }) => {
  // Give two ready rules the same pinned locator and independent decisions.
  const detail = structuredClone(readyDetail);
  const first = detail.case.decisions[0];
  const second = structuredClone(first);
  second.decisionId = "77777777-7777-4777-8777-777777777777";
  second.assessmentRuleId = second.decision.assessmentRuleId = "Rule-9";
  detail.case.decisions.push(second);
  detail.case.coverage[1] = {
    ...detail.case.coverage[1],
    resolutionState: detail.case.coverage[0].resolutionState,
    currentDecisionId: second.decisionId,
    decisionRevision: second.decisionRevision,
  };
  Object.assign(first.decision, {
    applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
    criteria: [],
    compliance: null,
  });
  const pinnedCatalog = structuredClone(catalog);
  for (const rule of pinnedCatalog.rules) {
    if (rule.assessmentRuleId === "Rule-3" || rule.assessmentRuleId === "Rule-9") {
      rule.legalRequirements[0].sources = [{ documentId: "147/2024/NĐ-CP", locator: "art-23::cl-2::pt-b" }];
    }
  }
  await openSelectedAudit(page, { detail, catalog: pinnedCatalog });
  await page.getByRole("tab", { name: "Findings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Provisions with results" })).toBeVisible();
  await expect(page.locator('[data-slot="finding-list-count"]')).toHaveText("Showing 1 of 1 findings");
  const results = page.locator('[data-slot="finding-detail-panel"]');
  await expect(results).toHaveCount(2);
  const excluded = results.filter({ has: page.getByRole("heading", { name: "Rule 3", exact: true }) });
  await expect(excluded.locator('[data-slot="compliance-outcome-badge"]')).toHaveText("Not applicable");
  await expect(excluded.locator('[data-slot="applicability-summary"]')).toContainText("Not applicable · 1 linked evidence item");
  await expect(excluded.locator('[data-slot="finding-conclusion"]')).toContainText("This rule does not apply");
});

test("partial download names only accepted Rule 3 and keeps Rule 9 pending", async ({
  page,
}) => {
  const state = await openSelectedAudit(page);
  await page.getByRole("checkbox", { name: "Rule 3 (Rule-3)" }).click();
  await page.getByRole("checkbox", { name: "Rule 9 (Rule-9)" }).click();
  await page.getByRole("button", { name: "Run selected rules" }).click();
  await expect.poll(() => state.sent.length).toBe(1);
  state.showResult();
  await page.reload();
  await page.getByRole("tab", { name: "View progress" }).click();

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "Download partial selected-rule result" })
      .click(),
  ]);
  const saved = await download.path();
  if (!saved) throw new Error("Partial export download did not produce a file");
  const content = JSON.parse(readFileSync(saved, "utf8"));
  expect(content.kind).toBe("PARTIAL_SELECTED_RULE_AUDIT");
  expect(content.requestedRuleIds).toEqual(["Rule-3", "Rule-9"]);
  expect(content.includedRuleIds).toEqual(["Rule-3"]);
  expect(content.notRequestedRuleCount).toBe(18);
  expect(content.results[0].evidence).toHaveLength(1);
});

test("provenance labels selected coverage without claiming a full Rule Set audit", async ({
  page,
}) => {
  await openSelectedAudit(page);
  await page.goto(`/assessments/${id}/provenance`);
  await page
    .locator("summary")
    .filter({ hasText: "Technical provenance" })
    .click();

  await expect(page.getByText("Selected-rule audit scope")).toBeVisible();
  await expect(
    page.getByText("1 / 2 requested rules ready", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText("18 rules not requested", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByText("Rules in pinned Rule Set", { exact: false }),
  ).toBeVisible();
});
