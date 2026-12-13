import assert from "node:assert/strict";
import { test } from "node:test";

import { click, installFetch, render, settle } from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES as EXEC,
  ASSESSMENT_LIFECYCLE_STATES as LIFE,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_RUNTIME_CONTROL_STATES } from "@lcsp/contracts/evidence";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { setAppLocale } from "../src/lib/locale.ts";
import { AssessmentConversation } from "../src/features/assessment-runtime/components/organisms/assessment-conversation.tsx";
import { AssessmentInteractionBar } from "../src/features/assessment-runtime/components/molecules/assessment-interaction-bar.tsx";
import { customerAssessmentState } from "../src/features/assessment-runtime/utils/customer-assessment-state.ts";
import { projectConversation } from "../src/features/assessment-runtime/utils/conversation-projection.ts";
import {
  ARTIFACT_ID,
  ASSESSMENT_ID,
  EXECUTION_ID,
  LABEL,
  detail,
  events,
} from "./support/assessment-conversation-fixtures.ts";

const NS = "pages.assessmentConversation.";
const t = (locale: "en" | "vi", key: string) =>
  resolveMessage(locale, `${NS}${key}` as MessageKey);
const noop = () => undefined;

function withClient(node: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

type Detail = ReturnType<typeof detail>;

async function renderBar(
  assessment: Detail,
  control: unknown = null,
  onRefresh: () => void = noop,
) {
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: control,
    [`POST /api/assessments/${ASSESSMENT_ID}/runtime/stop`]: {
      state: ASSESSMENT_RUNTIME_CONTROL_STATES.stopRequested,
      targetRunId: EXECUTION_ID,
      requestId: null,
    },
    [`POST /api/assessments/${ASSESSMENT_ID}/runtime/continue`]: {
      state: ASSESSMENT_RUNTIME_CONTROL_STATES.resumeRequested,
      targetRunId: EXECUTION_ID,
      requestId: null,
    },
  });
  const view = render(
    withClient(
      <AssessmentInteractionBar
        assessment={assessment}
        state={customerAssessmentState(assessment.lifecycle, assessment.runtime)}
        onRefresh={onRefresh}
      />,
    ),
  );
  await settle();
  return { view, stub };
}

const actions = (view: HTMLElement) =>
  Array.from(view.querySelectorAll<HTMLButtonElement>("[data-runtime-action]"));
const statusLine = (view: HTMLElement) =>
  view.querySelector('[data-slot="bar-status"]');

/** Interaction-bar states, R01-R09 (frames 1450-56 .. 1450-110, sub-frame: spec card). */
const BAR_CASES = [
  {
    row: "R127 R01 WORKING",
    options: { lifecycle: LIFE.ACTIVE, execution: EXEC.RUNNING },
    message: "bar.working",
    action: { name: "stop", label: "bar.stop", disabled: false },
    spinner: true,
  },
  {
    row: "R129 R03 PAUSED (execution stopped)",
    options: { lifecycle: LIFE.PAUSED, execution: EXEC.PAUSED },
    message: "bar.pausedSummary",
    action: { name: "continue", label: "bar.continue", disabled: false },
    spinner: false,
  },
  {
    row: "R131 R05 WAITING",
    options: { lifecycle: LIFE.WAITING_FOR_HUMAN, execution: EXEC.PAUSED },
    message: "bar.waiting",
    action: null,
    spinner: false,
  },
  {
    row: "R133 R07 BLOCKED",
    options: { lifecycle: LIFE.BLOCKED, execution: EXEC.PAUSED },
    message: "bar.needsAttention",
    action: null,
    refresh: true,
    spinner: false,
  },
  {
    row: "R134 R08 FAILED",
    options: { lifecycle: LIFE.ACTIVE, execution: EXEC.FAILED },
    message: "bar.failed",
    action: null,
    refresh: true,
    spinner: false,
  },
  {
    row: "R135 R09 CANCELLED",
    options: { lifecycle: LIFE.CANCELLED, execution: EXEC.CANCELLED },
    message: "bar.needsAttention",
    action: null,
    refresh: true,
    reassess: true,
    spinner: false,
  },
  {
    row: "R135b FAILED lifecycle",
    options: { lifecycle: LIFE.FAILED, execution: EXEC.FAILED },
    message: "bar.failed",
    action: null,
    refresh: true,
    reassess: true,
    spinner: false,
  },
] as const;

for (const locale of ["en", "vi"] as const) {
  for (const c of BAR_CASES) {
    test(`${c.row}: interaction bar (${locale})`, async () => {
      setAppLocale(locale);
      const refreshes: number[] = [];
      const { view, stub } = await renderBar(
        detail(c.options),
        null,
        () => refreshes.push(1),
      );
      try {
        const line = statusLine(view);
        assert.ok(line, "the bar exposes one status line");
        assert.equal(line.getAttribute("role"), "status");
        assert.equal(line.textContent?.trim(), t(locale, c.message));
        const found = actions(view);
        if (c.action) {
          assert.equal(found.length, 1, "exactly one runtime action");
          assert.equal(found[0].dataset.runtimeAction, c.action.name);
          assert.equal(found[0].disabled, c.action.disabled);
          assert.equal(found[0].textContent?.trim(), t(locale, c.action.label));
        } else {
          assert.equal(found.length, 0, "no Stop/Continue in this state");
        }
        assert.equal(view.querySelectorAll(".animate-spin").length > 0, c.spinner);
        const refresh = Array.from(view.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === t(locale, "bar.refresh"),
        );
        assert.equal(Boolean(refresh), "refresh" in c);
        // Reassess is offered only once the assessment itself is terminal; ACTIVE + failed execution is still reconcilable.
        const reassess = view.querySelector('[data-report-action="reassess"]');
        assert.equal(Boolean(reassess), "reassess" in c);
        if (reassess) {
          assert.equal(
            reassess.getAttribute("href"),
            `/assessments/${ASSESSMENT_ID}/reassess`,
          );
        }
        if (refresh) {
          click(refresh);
          assert.equal(refreshes.length, 1);
          assert.equal(
            stub.calls.filter((call) => call.method === "POST").length,
            0,
            "Refresh never retries the run on its own",
          );
        }
      } finally {
        stub.restore();
      }
    });
  }

  test(`R128 R02 STOPPING: disabled Stopping..., message says so, no duplicate stop (${locale})`, async () => {
    setAppLocale(locale);
    const { view, stub } = await renderBar(
      detail({ lifecycle: LIFE.ACTIVE, execution: EXEC.RUNNING }),
      {
        state: ASSESSMENT_RUNTIME_CONTROL_STATES.stopRequested,
        targetRunId: EXECUTION_ID,
        requestId: null,
      },
    );
    try {
      const [stop] = actions(view);
      assert.ok(stop);
      assert.equal(stop.disabled, true);
      assert.equal(stop.textContent?.trim(), t(locale, "bar.stopping"));
      assert.equal(statusLine(view)?.textContent?.trim(), t(locale, "bar.stopping"));
      click(stop);
      await settle();
      assert.equal(stub.calls.filter((call) => call.method === "POST").length, 0);
    } finally {
      stub.restore();
    }
  });

  test(`R130 R04 CONTINUING: disabled Continuing..., no duplicate continue (${locale})`, async () => {
    setAppLocale(locale);
    const { view, stub } = await renderBar(
      detail({ lifecycle: LIFE.PAUSED, execution: EXEC.PAUSED }),
      {
        state: ASSESSMENT_RUNTIME_CONTROL_STATES.resumeRequested,
        targetRunId: EXECUTION_ID,
        requestId: null,
      },
    );
    try {
      const [resume] = actions(view);
      assert.ok(resume);
      assert.equal(resume.disabled, true);
      assert.equal(resume.textContent?.trim(), t(locale, "bar.continuing"));
      click(resume);
      await settle();
      assert.equal(stub.calls.filter((call) => call.method === "POST").length, 0);
    } finally {
      stub.restore();
    }
  });

  test(`R132 R06 COMPLETE: completion line and report actions only with an active report (${locale})`, async () => {
    setAppLocale(locale);
    const withReport = await renderBar(
      detail({ lifecycle: LIFE.COMPLETE, execution: EXEC.SUCCEEDED, decisions: true, artifact: true }),
    );
    try {
      assert.equal(statusLine(withReport.view)?.textContent?.trim(), t(locale, "bar.complete"));
      assert.equal(actions(withReport.view).length, 0);
      assert.match(withReport.view.textContent ?? "", new RegExp(t(locale, "completion.viewReport")));
      assert.ok(ARTIFACT_ID);
    } finally {
      withReport.stub.restore();
    }
    const noReport = await renderBar(
      detail({ lifecycle: LIFE.COMPLETE, execution: EXEC.SUCCEEDED, decisions: true }),
    );
    try {
      assert.doesNotMatch(noReport.view.textContent ?? "", new RegExp(t(locale, "completion.viewReport")));
    } finally {
      noReport.stub.restore();
    }
  });

  test(`R118 P04F FINALIZING bar keeps the working message; Stop is not offered because the backend only accepts it for an ACTIVE run (${locale})`, async () => {
    setAppLocale(locale);
    const { view, stub } = await renderBar(
      detail({ lifecycle: LIFE.FINALIZING, execution: EXEC.RUNNING }),
    );
    try {
      assert.equal(statusLine(view)?.textContent?.trim(), t(locale, "bar.working"));
      assert.equal(actions(view).length, 0);
    } finally {
      stub.restore();
    }
  });
}

/** Full-page transcript notices, P04P/F/B/X/C (frames 1447-2 .. 1447-250, sub-frame: transcript agent turn). */
const NOTICE_CASES = [
  {
    row: "R117 P04P PAUSED",
    kind: "PAUSED",
    events: [events.execution(6, 14, EXEC.RUNNING, EXEC.PAUSED)],
    lifecycle: LIFE.PAUSED,
    execution: EXEC.PAUSED,
  },
  {
    row: "R118 P04F FINALIZING",
    kind: "FINALIZING",
    events: [events.lifecycle(6, 14, LIFE.ACTIVE, LIFE.FINALIZING)],
    lifecycle: LIFE.FINALIZING,
    execution: EXEC.RUNNING,
  },
  {
    row: "R119 P04B BLOCKED",
    kind: "BLOCKED",
    events: [
      events.lifecycle(6, 14, LIFE.ACTIVE, LIFE.BLOCKED, {
        reason: "COMPLIANCE_RULE_SET_UNAVAILABLE",
        reference: { requiredInputId: "55555555-5555-4555-8555-555555555555" },
      }),
    ],
    lifecycle: LIFE.BLOCKED,
    execution: EXEC.PAUSED,
    reason: "COMPLIANCE_RULE_SET_UNAVAILABLE",
  },
  {
    row: "R120 P04X FAILED",
    kind: "FAILED",
    events: [events.execution(6, 14, EXEC.RUNNING, EXEC.FAILED)],
    lifecycle: LIFE.ACTIVE,
    execution: EXEC.FAILED,
  },
  {
    row: "R121 P04C CANCELLED",
    kind: "CANCELLED",
    events: [events.lifecycle(6, 14, LIFE.ACTIVE, LIFE.CANCELLED)],
    lifecycle: LIFE.CANCELLED,
    execution: EXEC.CANCELLED,
  },
] as const;

for (const locale of ["en", "vi"] as const) {
  for (const c of NOTICE_CASES) {
    test(`${c.row}: transcript notice has title, explanation, next-step hint and a status pill (${locale})`, () => {
      setAppLocale(locale);
      const projection = projectConversation({
        assessmentId: ASSESSMENT_ID,
        events: [
          events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
          events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
          events.activity(3, 4, LABEL.RULE_INVESTIGATION_STARTED),
          ...c.events,
        ],
        detail: detail({ lifecycle: c.lifecycle, execution: c.execution }),
        requests: [],
        repository: { fullName: "acme/notice-service", commit: "c14f518" },
      });
      const view = render(
        withClient(
          <AssessmentConversation
            projection={projection}
            answerPending={false}
            answerFailed={false}
            onAnswer={noop}
          />,
        ),
      );
      const notice = view.querySelector(`[data-slot="conversation-notice"][data-notice="${c.kind}"]`);
      assert.ok(notice, `a ${c.kind} notice is in the transcript`);
      const text = notice.textContent ?? "";
      assert.ok(text.includes(t(locale, `notice.titles.${c.kind}`)), "title");
      assert.ok(text.includes(t(locale, `notice.hints.${c.kind}`)), "hint");
      assert.ok(text.includes(t(locale, `notice.pills.${c.kind}`)), "pill");
      if ("reason" in c)
        assert.ok(text.includes(t(locale, `notice.blockedReasons.${c.reason}`)), "blocker reason");
      assert.notEqual(
        t("en", `notice.titles.${c.kind}`),
        t("vi", `notice.titles.${c.kind}`),
        "en and vi copy are both authored",
      );
      // A FINALIZING run is still working, so its work turn legitimately keeps the spinner.
      if (c.kind !== "FINALIZING")
        assert.equal(view.querySelectorAll(".animate-spin").length, 0);
    });
  }
}
