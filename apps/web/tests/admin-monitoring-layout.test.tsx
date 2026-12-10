import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { WORKFLOW_ROLES, WORKFLOW_STATUSES, type WorkflowSnapshot } from "@lcsp/contracts/shared";
import { TooltipProvider } from "../src/components/ui/tooltip";
import { AdminWorkflowMonitoring } from "../src/features/admin/components/organisms/admin-workflow-monitoring";
import AdminMonitoringRoutePage from "../src/app/(admin)/admin/monitoring/page";
import { setAppLocale } from "../src/lib/locale";

test("Monitoring keeps one heading and exposes the five operations tabs", () => {
  setAppLocale("en");
  const client = new QueryClient();
  const html = renderToString(
    <QueryClientProvider client={client}>
      <AdminMonitoringRoutePage />
    </QueryClientProvider>,
  );

  assert.match(html, /<h1[^>]*>System monitoring<\/h1>/);
  assert.match(html, /<h2[^>]*>Live execution workflow<\/h2>/);
  assert.match(html, /<h2[^>]*>Runtime and infrastructure<\/h2>/);
  for (const name of [
    "Live Workflow",
    "Performance",
    "Containers &amp; Processes",
    "Agent Activity",
    "Live Logs",
  ]) {
    assert.ok(html.includes(name));
  }
});

test("AdminWorkflowMonitoring displays per-role counts across all non-generic agent roles", () => {
  setAppLocale("en");
  const snapshot: WorkflowSnapshot = {
    instanceId: "inst-multi-agent",
    sampledAt: "2026-12-09T07:00:00.000Z",
    truncated: false,
    timeline: { sequence: 1, events: [] },
    nodes: [
      {
        id: "r1",
        rootId: "r1",
        parentId: null,
        role: WORKFLOW_ROLES.assessmentRun,
        status: WORKFLOW_STATUSES.running,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 0,
        events: [],
      },
      {
        id: "a1",
        rootId: "r1",
        parentId: "r1",
        role: WORKFLOW_ROLES.assessmentAgent,
        status: WORKFLOW_STATUSES.running,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 1,
        events: [],
      },
      {
        id: "a2",
        rootId: "r1",
        parentId: "a1",
        role: WORKFLOW_ROLES.researchAgent,
        status: WORKFLOW_STATUSES.running,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 2,
        events: [],
      },
      {
        id: "a3",
        rootId: "r2",
        parentId: "r2",
        role: WORKFLOW_ROLES.rulePreparationAgent,
        status: WORKFLOW_STATUSES.running,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 1,
        events: [],
      },
      {
        id: "a4",
        rootId: "r2",
        parentId: "a3",
        role: WORKFLOW_ROLES.claimAuthor,
        status: WORKFLOW_STATUSES.waiting,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 0,
        events: [],
      },
      {
        id: "a5",
        rootId: "r3",
        parentId: null,
        role: WORKFLOW_ROLES.discoveryRun,
        status: WORKFLOW_STATUSES.running,
        startedAt: "2026-12-09T07:00:00.000Z",
        endedAt: null,
        toolCalls: 0,
        events: [],
      },
    ],
  };

  const html = renderToString(
    <TooltipProvider>
      <AdminWorkflowMonitoring
        stream={{
          snapshot,
          connected: true,
          received: true,
          packets: [],
          gap: false,
        }}
      />
    </TooltipProvider>,
  );

  for (const role of [
    WORKFLOW_ROLES.assessmentAgent,
    WORKFLOW_ROLES.researchAgent,
    WORKFLOW_ROLES.rulePreparationAgent,
    WORKFLOW_ROLES.claimAuthor,
    WORKFLOW_ROLES.generalPurposeAgent,
    WORKFLOW_ROLES.discoveryRun,
  ]) {
    assert.ok(
      html.includes(`data-workflow-role-summary="${role}"`),
      `Missing summary card for agent role ${role}`,
    );
  }
});
