import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  RULE_AUDIT_PROGRESS_STATES,
  type CustomerTrackingAssessmentItem,
} from "@lcsp/contracts/assessment-domain";

import {
  DATA_TABLE_CELL_TONES,
  DATA_TABLE_ROW_DENSITIES,
} from "../src/components/types/data-table.types.ts";
import {
  DataTable,
  DataTableCell,
  DataTableHead,
  DataTableHeaderRow,
  DataTableRow,
} from "../src/components/molecules/data-table.tsx";
import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list.tsx";
import { PREVIOUS_RESULT_KINDS } from "../src/features/assessment-runtime/config/rule-selection.config.ts";
import { SelectableRuleList } from "../src/features/assessment-runtime/components/organisms/selectable-rule-list.tsx";
import {
  SETUP_STATUS_ROW_TONES,
  SetupStatusPanel,
} from "../src/features/assessment-flow/components/molecules/setup-status-panel.tsx";
import { AssessmentList } from "../src/features/tracking/components/organisms/assessment-list.tsx";
import {
  InformationRequestList,
  REQUEST_STATUS_FILTERS,
} from "../src/features/tracking/components/organisms/information-request-list.tsx";
import { TrackingReportsPage } from "../src/features/tracking/components/organisms/tracking-reports-page.tsx";
import {
  ASSESSMENT_LIST_DATE_FILTERS,
  ASSESSMENT_LIST_SORT_OPTIONS,
  ASSESSMENT_LIST_STATUS_FILTERS,
} from "../src/features/tracking/types/assessment-list.types.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { byText, click, installFetch, render, settle } from "./support/dom.ts";

const ready = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-ready-detail.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const trackingMock = JSON.parse(
  readFileSync(
    new URL("../src/public/assets/mocks/customer-tracking.json", import.meta.url),
    "utf8",
  ),
);

function decisionTurn(assessmentRuleId: string, evidenceRefs: number) {
  const base = structuredClone(ready.case.decisions[0]);
  base.assessmentRuleId = assessmentRuleId;
  base.decision.assessmentRuleId = assessmentRuleId;
  base.decision.references = Array.from({ length: evidenceRefs }, (_, index) => ({
    type: "ASSESSMENT_EVIDENCE",
    evidenceId: `88888888-8888-4888-8888-88888888888${index}`,
  }));
  return {
    kind: "DECISION",
    id: `decision:${assessmentRuleId}`,
    sequence: 1,
    at: "2026-10-11T10:00:00.000Z",
    decisionId: base.decisionId,
    assessmentRuleId,
    concept: null,
    record: base,
  };
}

function trackingItem(
  id: string,
  name: string,
): CustomerTrackingAssessmentItem {
  return {
    assessmentId: id,
    name,
    lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
    executionState: AGENT_EXECUTION_STATES.RUNNING,
    repository: {
      name: "repo",
      owner: "org",
      pinnedCommit: "a".repeat(40),
      latestCommit: "a".repeat(40),
      observedAt: "2026-11-18T00:00:00.000Z",
      freshnessStatus: "FRESHNESS_CURRENT",
      isStale: false,
    },
    repositories: [],
    ruleSet: {
      ruleSetVersionId: "11111111-1111-4111-8111-111111111111",
      ruleSetName: "Decree 13",
      ruleSetVersion: "v1",
      isCurrent: true,
    },
    trust: { isTrustworthy: true, trustStatus: "IN_PROGRESS", reason: null },
    compliance: {
      compliantCount: 4,
      nonCompliantCount: 1,
      notApplicableCount: 1,
      unresolvedCount: 2,
    },
    report: {
      hasFinalReport: false,
      finalReportArtifactId: null,
      finalReportCreatedAt: null,
      isReady: false,
    },
    pendingActionCount: 0,
    updatedAt: "2026-11-18T14:10:00.000Z",
  };
}

function withQuery(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

beforeEach(() => setAppLocale("en"));
afterEach(() => setAppLocale("en"));

describe("DataTable (shared Light table chrome)", () => {
  it("exposes row density and cell tone roles, with header cells as column headers", () => {
    const root = render(
      <DataTable>
        <thead>
          <DataTableHeaderRow>
            <DataTableHead>Name</DataTableHead>
            <DataTableHead>Open</DataTableHead>
          </DataTableHeaderRow>
        </thead>
        <tbody>
          <DataTableRow density={DATA_TABLE_ROW_DENSITIES.compact}>
            <DataTableCell tone={DATA_TABLE_CELL_TONES.primary}>A</DataTableCell>
            <DataTableCell tone={DATA_TABLE_CELL_TONES.action}>Go</DataTableCell>
          </DataTableRow>
        </tbody>
      </DataTable>,
    );
    assert.deepEqual(
      [...root.querySelectorAll("th")].map((th) => th.textContent),
      ["Name", "Open"],
    );
    const row = root.querySelector("tbody tr");
    assert.equal(row?.getAttribute("data-density"), "compact");
    assert.deepEqual(
      [...(row?.querySelectorAll("td") ?? [])].map((td) =>
        td.getAttribute("data-tone"),
      ),
      ["primary", "action"],
    );
  });
});

describe("R148 finding row (LCSP Data / Finding list row)", () => {
  it("stacks name and plain evidence text, takes the legal reference from the rule catalog and never from the rationale, without an evidence badge", () => {
    const root = render(
      withQuery(<FindingList turns={[decisionTurn("Rule-3", 2) as never]} />),
    );
    const row = root.querySelector("ul button");
    assert.ok(row, "finding row button");
    const text = row.textContent ?? "";
    // A rule without a recorded concept gets a neutral title, never its internal id.
    assert.ok(text.includes("Related legal requirement"));
    assert.ok(!text.includes("Rule-3"));
    assert.ok(text.includes("2 items"));
    // The reference line comes from the pinned rule catalog (not loaded here), so the rationale must not stand in for it.
    assert.ok(
      !text.includes("Deletion is based"),
      `the rationale is not a legal reference: ${text}`,
    );
    assert.ok(
      text.indexOf("Related legal requirement") < text.indexOf("2 items"),
      `name before evidence: ${text}`,
    );
    // Only the outcome is a badge; the evidence count stays plain row text.
    assert.equal(row.querySelectorAll('[data-slot="badge"]').length, 1);
    assert.equal(
      row.querySelector("[data-evidence-state]")?.closest('[data-slot="badge"]'),
      null,
      "evidence count is row text, not a badge",
    );
  });

  it("marks missing evidence distinctly and moves the selection highlight on click", () => {
    const root = render(
      withQuery(
        <FindingList
          turns={[
            decisionTurn("Rule-1", 1) as never,
            decisionTurn("Rule-2", 0) as never,
          ]}
        />,
      ),
    );
    const rows = [...root.querySelectorAll("ul button")];
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.getAttribute("aria-current"), "true");
    assert.equal(rows[1]!.getAttribute("aria-current"), null);
    assert.equal(
      rows[1]!.querySelector("[data-evidence-state]")?.getAttribute(
        "data-evidence-state",
      ),
      "missing",
    );
    assert.match(rows[1]!.textContent ?? "", /Missing evidence/);
    click(rows[1]!);
    assert.equal(rows[1]!.getAttribute("aria-current"), "true");
    assert.equal(rows[0]!.getAttribute("aria-current"), null);
  });
});

describe("R149 setup status row (LCSP Data / Setup status row)", () => {
  it("renders label, context and tone-coded badge per row with no decorative rail", () => {
    const root = render(
      <SetupStatusPanel
        rows={[
          {
            id: "a",
            label: "Repository connection saved",
            context: "GitHub",
            badgeLabel: "Done",
            tone: SETUP_STATUS_ROW_TONES.success,
          },
          {
            id: "b",
            label: "Setup could not be completed",
            context: "Check credentials",
            badgeLabel: "Setup failed",
            tone: SETUP_STATUS_ROW_TONES.danger,
          },
        ]}
      />,
    );
    const items = [...root.querySelectorAll("li")];
    assert.equal(items.length, 2);
    assert.deepEqual(
      items.map((li) => li.getAttribute("data-tone")),
      ["success", "danger"],
    );
    const text = items[1]!.textContent ?? "";
    assert.ok(
      text.indexOf("Setup could not be completed") <
        text.indexOf("Check credentials") &&
        text.indexOf("Check credentials") < text.indexOf("Setup failed"),
    );
    assert.equal(
      items[0]!.querySelector('[aria-hidden="true"]'),
      null,
      "Figma row has no accent rail; the badge carries the status",
    );
  });
});

describe("R150 selectable rule row (LCSP Data / Selectable rule row)", () => {
  const rules = [
    {
      assessmentRuleId: "rule-1",
      concept: "Account-log retention",
      legalReference: "Decree 147 · Art. 27(2)(b)",
      progress: RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED,
      previousResult: PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
      evidenceCount: 2,
    },
    {
      assessmentRuleId: "rule-2",
      concept: "Account verification",
      legalReference: "Decree 147 · Art. 27(3)(b)",
      progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
      previousResult: PREVIOUS_RESULT_KINDS.COMPLIANT,
      evidenceCount: 0,
      decisionId: "dec-2",
    },
  ];

  it("toggles each rule independently, keeps ready rules selectable and shows evidence as row text", () => {
    const toggled: string[] = [];
    const root = render(
      <SelectableRuleList
        rules={rules}
        selectedIds={["rule-1"]}
        onToggleRule={(id) => toggled.push(id)}
      />,
    );
    const rows = [...root.querySelectorAll("tbody tr")];
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => row.getAttribute("data-density")),
      ["default", "default"],
    );
    assert.deepEqual(
      rows.map((row) => row.getAttribute("data-selected")),
      ["true", "false"],
    );
    const boxes = rows.map((row) => row.querySelector('[role="checkbox"]'));
    // Every row is selectable: a rule that already has a result can be re-evaluated (Figma 76).
    assert.notEqual(boxes[1]?.getAttribute("aria-disabled"), "true");
    click(boxes[0] as Element);
    assert.deepEqual(toggled, ["rule-1"]);
    assert.match(
      rows[0]!.querySelector("[data-evidence-state]")?.textContent ?? "",
      /2 items/,
    );
    assert.equal(
      rows[1]!.querySelector("[data-evidence-state]")?.getAttribute(
        "data-evidence-state",
      ),
      "missing",
    );
    assert.equal(
      [...rows[1]!.querySelectorAll("button")].some((b) => /View result/.test(b.textContent ?? "")),
      false,
    );
  });
});

describe("R151/R152 assessment table and list row", () => {
  it("renders tall two-line rows under the Light header band, with the link and row actions per assessment", () => {
    const root = render(
      withQuery(
        <AssessmentList
          assessments={[
            trackingItem("1", "Social network"),
            trackingItem("2", "Checkout & payment"),
          ]}
          search=""
          onSearchChange={() => {}}
          statusFilter={ASSESSMENT_LIST_STATUS_FILTERS.all}
          onStatusFilterChange={() => {}}
          dateFilter={ASSESSMENT_LIST_DATE_FILTERS.all}
          onDateFilterChange={() => {}}
          sortBy={ASSESSMENT_LIST_SORT_OPTIONS.recentlyUpdated}
          onSortByChange={() => {}}
          offset={0}
          onOffsetChange={() => {}}
          onResetFilters={() => {}}
        />,
      ),
    );
    assert.deepEqual(
      [...root.querySelectorAll("th")].map((th) => th.textContent?.trim()),
      [
        "Assessment / repository",
        "Updated",
        "Coverage",
        "Status",
        "Next action",
      ],
    );
    const rows = [...root.querySelectorAll("tbody tr")];
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.getAttribute("data-density"), "tall");
      const first = row.querySelector("td");
      assert.equal(first?.getAttribute("data-tone"), "plain");
      assert.ok(first?.querySelector("a"), "assessment name is a link");
      assert.ok(
        row.querySelector('button[aria-label*="Social network"], button[aria-label*="Checkout"]'),
        "row actions menu trigger names its assessment",
      );
    }
    assert.match(rows[0]!.textContent ?? "", /org\/repo/);
  });
});

describe("R153 report row (LCSP Data / Table row / reports)", () => {
  it("lists each report as a compact row: title link, repository, status, date, actions", async () => {
    const stub = installFetch({
      "GET /api/assessments/tracking/reports": trackingMock.reports,
    });
    try {
      const root = render(withQuery(<TrackingReportsPage />));
      await settle();
      click(byText(root, "button", /List/));
      await settle();
      const rows = [...root.querySelectorAll("tbody tr")];
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.getAttribute("data-density"), "compact");
      const cells = [...rows[0]!.querySelectorAll("td")];
      assert.deepEqual(
        cells.map((cell) => cell.getAttribute("data-tone")),
        ["primary", "muted", "plain", "muted", "action"],
      );
      assert.equal(
        cells[0]!.querySelector("a")?.getAttribute("href"),
        "/assessments/11111111-1111-4111-8111-111111111111/report",
      );
      assert.match(cells[1]!.textContent ?? "", /enterprise-org\/checkout-service/);
    } finally {
      stub.restore();
    }
  });
});

describe("R154 request row (LCSP Data / Table row / requests)", () => {
  it("shows question, assessment, status badge and an Answer or View answer action per row", () => {
    const selected: string[] = [];
    const root = render(
      <InformationRequestList
        rows={[
          {
            requestId: "req-1",
            assessmentId: "assess-1",
            assessmentName: "Social network",
            assessmentRuleId: "rule-1",
            question: "Where is account information stored?",
            unresolvedFact: "Data storage location",
            createdAt: "2026-11-26T14:10:00.000Z",
            open: true,
            destinationUrl: "/assessments/assess-1?requestId=req-1",
          },
          {
            requestId: "req-2",
            assessmentId: "assess-2",
            assessmentName: "Checkout & payment",
            assessmentRuleId: "rule-2",
            question: "Identity verification method?",
            unresolvedFact: "Identity verification",
            createdAt: "2026-11-23T10:00:00.000Z",
            open: false,
            destinationUrl: "/assessments/assess-2?requestId=req-2",
          },
        ]}
        totalCount={2}
        search=""
        onSearchChange={() => {}}
        statusFilter={REQUEST_STATUS_FILTERS.all}
        onStatusFilterChange={() => {}}
        onViewAll={() => {}}
        offset={0}
        limit={10}
        onPageChange={() => {}}
        onSelectRequest={(row) => selected.push(row.requestId)}
      />,
    );
    const rows = [...root.querySelectorAll("tbody tr")];
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((row) => row.getAttribute("data-density")),
      ["compact", "compact"],
    );
    const first = [...rows[0]!.querySelectorAll("td")];
    assert.deepEqual(
      first.map((cell) => cell.getAttribute("data-tone")),
      ["primary", "muted", "muted", "plain", "action"],
    );
    assert.match(first[0]!.textContent ?? "", /Data storage location/);
    assert.match(first[3]!.textContent ?? "", /Needs information/);
    assert.equal(first[4]!.textContent?.trim(), "Answer");
    assert.equal(
      [...rows[1]!.querySelectorAll("td")][4]!.textContent?.trim(),
      "View answer",
    );
    click(byText(rows[1]!, "button", "View answer"));
    assert.deepEqual(selected, ["req-2"]);
  });
});
