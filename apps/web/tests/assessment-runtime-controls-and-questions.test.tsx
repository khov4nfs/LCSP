import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES as EXEC,
  ASSESSMENT_LIFECYCLE_STATES as LIFE,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_RUNTIME_CONTROL_STATES as CTRL } from "@lcsp/contracts/evidence";
import { LOCALES } from "@lcsp/contracts/shared";
import { ASSESSMENT_AUDIT_MODES } from "@lcsp/contracts/assessment-domain";
import { setAppLocale } from "../src/lib/locale.ts";
import { AssessmentRuntimeControls } from "../src/features/assessment-runtime/components/molecules/assessment-runtime-controls.tsx";
import { AssessmentChatView } from "../src/features/assessment-runtime/components/organisms/assessment-chat-view.tsx";
import {
  ASSESSMENT_ID as CHAT_ASSESSMENT_ID,
  EXECUTION_ID as CHAT_EXECUTION_ID,
  RULE_SET_ID,
  COMMIT,
  SNAPSHOT_ID,
  detail as buildAssessmentDetail,
} from "./support/assessment-conversation-fixtures.ts";
import {
  projectAssessmentRuntimeControl,
  RUNTIME_CONTROL_BUTTON_ACTIONS,
  RUNTIME_CONTROL_PHASES,
} from "../src/features/assessment-runtime/utils/assessment-runtime-control-projection.ts";
import {
  StructuredAnswerControl,
  toggleMultiSelectChoice,
} from "../src/features/assessment-runtime/components/molecules/structured-answer-control.tsx";
import {
  STRUCTURED_ANSWER_MODES,
  type StructuredAnswer,
} from "../src/features/assessment-runtime/types/structured-answer.types.ts";
import { byText, click, installFetch, render, settle } from "./support/dom.ts";

const ASSESSMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STALE_RUN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

setAppLocale(LOCALES[0]);

function withQueryClient(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

test("projectAssessmentRuntimeControl maps Running -> Pause, StopRequested -> Pausing disabled, Paused -> Resume, ResumeRequested -> Resuming disabled", () => {
  const running = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.RUNNING,
    targetRunId: RUN_ID,
    controlResult: null,
  });
  assert.equal(running.phase, RUNTIME_CONTROL_PHASES.RUNNING);
  assert.equal(running.action, RUNTIME_CONTROL_BUTTON_ACTIONS.PAUSE);
  assert.equal(running.disabled, false);

  const pausing = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.RUNNING,
    targetRunId: RUN_ID,
    controlResult: { state: CTRL.stopRequested, targetRunId: RUN_ID, requestId: null },
  });
  assert.equal(pausing.phase, RUNTIME_CONTROL_PHASES.PAUSING);
  assert.equal(pausing.action, RUNTIME_CONTROL_BUTTON_ACTIONS.PAUSE);
  assert.equal(pausing.disabled, true);

  const paused = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.PAUSED,
    executionState: EXEC.PAUSED,
    targetRunId: RUN_ID,
    controlResult: { state: CTRL.stopped, targetRunId: RUN_ID, requestId: null },
  });
  assert.equal(paused.phase, RUNTIME_CONTROL_PHASES.PAUSED);
  assert.equal(paused.action, RUNTIME_CONTROL_BUTTON_ACTIONS.RESUME);
  assert.equal(paused.disabled, false);

  const resuming = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.PAUSED,
    executionState: EXEC.PAUSED,
    targetRunId: RUN_ID,
    controlResult: { state: CTRL.resumeRequested, targetRunId: RUN_ID, requestId: null },
  });
  assert.equal(resuming.phase, RUNTIME_CONTROL_PHASES.RESUMING);
  assert.equal(resuming.action, RUNTIME_CONTROL_BUTTON_ACTIONS.RESUME);
  assert.equal(resuming.disabled, true);
});

test("projectAssessmentRuntimeControl blocks Resume on COMPLETED and material HITL wait, and ignores stale targetRunId", () => {
  const completed = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.COMPLETE,
    executionState: EXEC.SUCCEEDED,
    targetRunId: RUN_ID,
  });
  assert.equal(completed.phase, RUNTIME_CONTROL_PHASES.COMPLETED);
  assert.equal(completed.action, null);

  const hitlWait = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.WAITING_FOR_HUMAN,
    executionState: EXEC.PAUSED,
    targetRunId: RUN_ID,
    hasOpenHumanRequest: true,
  });
  assert.equal(hitlWait.phase, RUNTIME_CONTROL_PHASES.WAITING_FOR_HUMAN);
  assert.equal(hitlWait.action, null);
  assert.equal(hitlWait.canResume, false);

  const staleControl = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.RUNNING,
    targetRunId: RUN_ID,
    controlResult: { state: CTRL.stopRequested, targetRunId: STALE_RUN_ID, requestId: null },
  });
  assert.equal(staleControl.phase, RUNTIME_CONTROL_PHASES.RUNNING);
  assert.equal(staleControl.disabled, false);
});

test("projectAssessmentRuntimeControl keeps Stop/Resume visible but disabled while execution or run id is syncing", () => {
  const queued = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.QUEUED,
    targetRunId: RUN_ID,
  });
  assert.equal(queued.action, RUNTIME_CONTROL_BUTTON_ACTIONS.PAUSE);
  assert.equal(queued.phase, RUNTIME_CONTROL_PHASES.SYNCING);
  assert.equal(queued.disabled, true);

  const activeNoRun = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.RUNNING,
    targetRunId: null,
  });
  assert.equal(activeNoRun.action, RUNTIME_CONTROL_BUTTON_ACTIONS.PAUSE);
  assert.equal(activeNoRun.disabled, true);

  // The control poll supplies the run id when the detail has none, so Stop becomes usable.
  const runFromControl = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.ACTIVE,
    executionState: EXEC.RUNNING,
    targetRunId: null,
    controlResult: { state: CTRL.running, targetRunId: RUN_ID, requestId: null },
  });
  assert.equal(runFromControl.disabled, false);
  assert.equal(runFromControl.targetRunId, RUN_ID);

  const pausedNoRun = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.PAUSED,
    executionState: EXEC.PAUSED,
    targetRunId: null,
  });
  assert.equal(pausedNoRun.action, RUNTIME_CONTROL_BUTTON_ACTIONS.RESUME);
  assert.equal(pausedNoRun.disabled, true);

  const pausedResumeFromControl = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.PAUSED,
    executionState: EXEC.PAUSED,
    targetRunId: null,
    controlResult: { state: CTRL.stopped, targetRunId: RUN_ID, requestId: null },
  });
  assert.equal(pausedResumeFromControl.disabled, false);

  const pausedMidTransition = projectAssessmentRuntimeControl({
    lifecycleState: LIFE.PAUSED,
    executionState: EXEC.QUEUED,
    targetRunId: RUN_ID,
  });
  assert.equal(pausedMidTransition.action, RUNTIME_CONTROL_BUTTON_ACTIONS.RESUME);
  assert.equal(pausedMidTransition.disabled, true);
});

test("AssessmentRuntimeControls handles Pause -> Stopping disabled", async () => {
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: {
      state: CTRL.running,
      targetRunId: RUN_ID,
      requestId: null,
    },
    [`POST /api/assessments/${ASSESSMENT_ID}/runtime/stop`]: {
      state: CTRL.stopRequested,
      targetRunId: RUN_ID,
      requestId: null,
    },
  });
  try {
    const view = render(
      withQueryClient(
        <AssessmentRuntimeControls
          assessmentId={ASSESSMENT_ID}
          lifecycleState={LIFE.ACTIVE}
          executionState={EXEC.RUNNING}
          targetRunId={RUN_ID}
        />,
      ),
    );
    await settle();
    const pauseBtn = view.querySelector<HTMLButtonElement>('[data-runtime-action="stop"]');
    assert.ok(pauseBtn);
    assert.match(pauseBtn.textContent ?? "", /Stop/);
    assert.equal(pauseBtn.disabled, false);

    click(pauseBtn);
    await settle();
    assert.ok(
      stub.calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/api/assessments/${ASSESSMENT_ID}/runtime/stop`),
      ),
    );
  } finally {
    stub.restore();
  }

  const stubPausing = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: {
      state: CTRL.stopRequested,
      targetRunId: RUN_ID,
      requestId: null,
    },
  });
  try {
    const view = render(
      withQueryClient(
        <AssessmentRuntimeControls
          assessmentId={ASSESSMENT_ID}
          lifecycleState={LIFE.ACTIVE}
          executionState={EXEC.RUNNING}
          targetRunId={RUN_ID}
        />,
      ),
    );
    await settle();
    const pausingBtn = view.querySelector<HTMLButtonElement>('[data-runtime-action="stop"]');
    assert.ok(pausingBtn);
    assert.match(pausingBtn.textContent ?? "", /Stopping/);
    assert.equal(pausingBtn.disabled, true);
  } finally {
    stubPausing.restore();
  }
});

test("AssessmentRuntimeControls shows recoverable error and reconciles on Refresh when mutation fails", async () => {
  let reconciled = 0;
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: {
      state: CTRL.running,
      targetRunId: RUN_ID,
      requestId: null,
    },
    [`POST /api/assessments/${ASSESSMENT_ID}/runtime/stop`]: new Response(
      JSON.stringify({ ok: false, problem: { status: 409, code: "RUNTIME_CONTROL_TARGET_STALE" } }),
      { status: 409, headers: { "content-type": "application/json" } },
    ),
  });
  try {
    const view = render(
      withQueryClient(
        <AssessmentRuntimeControls
          assessmentId={ASSESSMENT_ID}
          lifecycleState={LIFE.ACTIVE}
          executionState={EXEC.RUNNING}
          targetRunId={RUN_ID}
          onReconcile={() => {
            reconciled += 1;
          }}
        />,
      ),
    );
    await settle();
    const pauseBtn = view.querySelector<HTMLButtonElement>('[data-runtime-action="stop"]');
    assert.ok(pauseBtn);
    click(pauseBtn);
    await settle();

    const alert = view.querySelector('[role="alert"]');
    assert.ok(alert);
    const refreshBtn = view.querySelector<HTMLButtonElement>('[data-runtime-action="reconcile-error"]');
    assert.ok(refreshBtn);
    click(refreshBtn);
    await settle();
    assert.equal(reconciled, 1);
  } finally {
    stub.restore();
  }
});

test("Multi-select enforces mutually exclusive None of these and displays selection count", () => {
  const choices = [
    { value: "enc", label: "Encryption at rest" },
    { value: "audit", label: "Audit logging" },
    { value: "none_of_these", label: "None of these" },
  ];

  // Selecting normal options works, then selecting None of these clears them.
  let picked = toggleMultiSelectChoice([], choices[0], choices);
  picked = toggleMultiSelectChoice(picked, choices[1], choices);
  assert.deepEqual(picked, ["enc", "audit"]);
  picked = toggleMultiSelectChoice(picked, choices[2], choices);
  assert.deepEqual(picked, ["none_of_these"]);
  // Selecting a normal option clears None of these.
  picked = toggleMultiSelectChoice(picked, choices[0], choices);
  assert.deepEqual(picked, ["enc"]);

  const submitted: StructuredAnswer[] = [];
  const view = render(
    <StructuredAnswerControl
      mode={STRUCTURED_ANSWER_MODES.MULTI_CHOICE}
      choices={choices}
      idBase="multi-test"
      onSubmit={(answer) => submitted.push(answer)}
    />,
  );
  assert.match(view.textContent ?? "", /0 selected/);
  const boxes = [...view.querySelectorAll('[role="checkbox"]')];
  assert.equal(boxes.length, 3);
  click(boxes[0]);
  click(boxes[1]);
  assert.match(view.textContent ?? "", /2 selected/);
  click(boxes[2]);
  assert.match(view.textContent ?? "", /1 selected/);
  const submitBtn = byText<HTMLButtonElement>(view, "button", "Submit answer");
  assert.ok(submitBtn);
  assert.equal(submitBtn.disabled, false);
  click(submitBtn);
  assert.deepEqual(submitted, [{ doesNotKnow: false, answer: "none_of_these" }]);
});

test("Boolean mode submits a selected false answer without a separate unknown action", () => {
  const submitted: StructuredAnswer[] = [];
  const view = render(
    <StructuredAnswerControl
      mode={STRUCTURED_ANSWER_MODES.BOOLEAN}
      choices={[
        { value: "true", label: "Yes", recommended: true },
        { value: "false", label: "No" },
      ]}
      idBase="bool-test"
      failed={true}
      onSubmit={(answer) => submitted.push(answer)}
    />,
  );
  const submitBtn = byText<HTMLButtonElement>(view, "button", "Submit answer");
  assert.ok(submitBtn);
  assert.equal(submitBtn.disabled, true, "cannot submit empty boolean");

  assert.match(view.textContent ?? "", /Suggested answer: Yes/);
  assert.deepEqual(submitted, []);

  const radios = [...view.querySelectorAll('[role="radio"]')];
  assert.equal(radios.length, 2);
  click(radios[1]); // "No" -> "false"
  assert.equal(submitBtn.disabled, false);
  click(submitBtn);
  assert.doesNotMatch(view.textContent ?? "", /I don't know/i);
  assert.deepEqual(submitted, [
    { doesNotKnow: false, answer: "false" },
  ]);
  assert.ok(view.querySelector('[role="alert"]'));
});

test("AssessmentChatView preserves single Pause and Resume buttons in workspace header across all tabs in CUSTOMER_SELECTED mode", async () => {
  const runningDetail = buildAssessmentDetail({
    lifecycle: LIFE.ACTIVE,
    execution: EXEC.RUNNING,
  });
  runningDetail.case = {
    ...runningDetail.case!,
    auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
    auditRequestRevision: 1,
  };
  const runningRuleCatalog = {
    assessmentId: CHAT_ASSESSMENT_ID,
    ruleSetVersionId: RULE_SET_ID,
    ruleSetDigest: "d".repeat(64),
    repositorySnapshotId: SNAPSHOT_ID,
    repositoryCommit: COMMIT,
    auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
    latestRequestId: null,
    latestRequestStatus: null,
    total: 0,
    offset: 0,
    nextOffset: null,
    groups: [],
    rules: [],
  };
  const stubRunning = installFetch({
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}`]: runningDetail,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/human-requests`]: {
      assessmentId: CHAT_ASSESSMENT_ID,
      caseRevision: 1,
      requests: [],
    },
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/events?afterSequence=0&limit=500`]:
      {
        assessmentId: CHAT_ASSESSMENT_ID,
        events: [],
        lastSequence: 0,
      },
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/repository-setup`]: null,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/rules`]: runningRuleCatalog,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/runtime/control`]: {
      state: CTRL.running,
      targetRunId: CHAT_EXECUTION_ID,
      requestId: null,
    },
    [`POST /api/assessments/${CHAT_ASSESSMENT_ID}/runtime/stop`]: {
      state: CTRL.stopRequested,
      targetRunId: CHAT_EXECUTION_ID,
      requestId: null,
    },
  });
  try {
    const view = render(
      withQueryClient(<AssessmentChatView assessmentId={CHAT_ASSESSMENT_ID} />),
    );
    await settle();
    const stopInHeader = view.querySelector<HTMLButtonElement>(
      'header [data-runtime-action="stop"]',
    );
    assert.ok(
      stopInHeader,
      "Expected Pause button in workspace header on Overview tab while RUNNING",
    );
    assert.equal(
      view.querySelectorAll('[data-runtime-action="stop"]').length,
      1,
      "Pause button must render once without duplication",
    );

    // Switching away from Overview must keep the Pause button visible in the header.
    const findingsTab = byText(view, "button", "Findings");
    assert.ok(findingsTab);
    click(findingsTab);
    await settle();
    const stopOnFindings = view.querySelector<HTMLButtonElement>(
      'header [data-runtime-action="stop"]',
    );
    assert.ok(
      stopOnFindings,
      "Expected Pause button in workspace header on Findings tab",
    );

    click(stopOnFindings);
    await settle();
    assert.ok(
      stubRunning.calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(`/api/assessments/${CHAT_ASSESSMENT_ID}/runtime/stop`),
      ),
    );
  } finally {
    stubRunning.restore();
  }

  const pausedDetail = buildAssessmentDetail({
    lifecycle: LIFE.PAUSED,
    execution: EXEC.PAUSED,
  });
  pausedDetail.case = {
    ...pausedDetail.case!,
    auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
    auditRequestRevision: 1,
  };
  const stubPaused = installFetch({
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}`]: pausedDetail,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/human-requests`]: {
      assessmentId: CHAT_ASSESSMENT_ID,
      caseRevision: 1,
      requests: [],
    },
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/events?afterSequence=0&limit=500`]:
      {
        assessmentId: CHAT_ASSESSMENT_ID,
        events: [],
        lastSequence: 0,
      },
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/repository-setup`]: null,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/rules`]: runningRuleCatalog,
    [`GET /api/assessments/${CHAT_ASSESSMENT_ID}/runtime/control`]: {
      state: CTRL.stopped,
      targetRunId: CHAT_EXECUTION_ID,
      requestId: null,
    },
    [`POST /api/assessments/${CHAT_ASSESSMENT_ID}/runtime/continue`]: {
      state: CTRL.resumeRequested,
      targetRunId: CHAT_EXECUTION_ID,
      requestId: null,
    },
  });
  try {
    const view = render(
      withQueryClient(<AssessmentChatView assessmentId={CHAT_ASSESSMENT_ID} />),
    );
    await settle();
    const resumeInHeader = view.querySelector<HTMLButtonElement>(
      'header [data-runtime-action="continue"]',
    );
    assert.ok(
      resumeInHeader,
      "Expected Resume button in workspace header on Overview tab while PAUSED",
    );
    assert.equal(
      view.querySelectorAll('[data-runtime-action="continue"]').length,
      1,
      "Resume button must render once without duplication",
    );

    click(resumeInHeader);
    await settle();
    assert.ok(
      stubPaused.calls.some(
        (call) =>
          call.method === "POST" &&
          call.url.endsWith(
            `/api/assessments/${CHAT_ASSESSMENT_ID}/runtime/continue`,
          ),
      ),
    );
  } finally {
    stubPaused.restore();
  }
});
