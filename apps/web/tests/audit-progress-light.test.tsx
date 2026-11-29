import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_RUNTIME_CONTROL_STATES } from "@lcsp/contracts/evidence";
import { render, click, byText, installFetch, settle } from "./support/dom.ts";
import { AssessmentRuntimeControls } from "../src/features/assessment-runtime/components/molecules/assessment-runtime-controls.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import { AuditProgressPanel } from "../src/features/assessment-runtime/components/molecules/audit-progress-panel.tsx";
import {
  AUDIT_RUN_STATES,
  deriveAuditRunState,
} from "../src/features/assessment-runtime/utils/audit-run-state.ts";

/**
 * LCSP-426 P6.B/C: selected-rule audit request & progress (Figma 77, 77A). Behavior only: roles, text, aria, state.
 */
const READY = {
  assessmentRuleId: "Rule-1",
  concept: "Account-log retention",
  progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
  decisionId: "dec-1",
};
const RUNNING = {
  assessmentRuleId: "Rule-5",
  concept: "Removal requests",
  progress: RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
};
const FAILED = {
  assessmentRuleId: "Rule-6",
  concept: "User consent",
  progress: RULE_AUDIT_PROGRESS_STATES.FAILED,
};
const WAITING = {
  assessmentRuleId: "Rule-7",
  concept: "Account data storage",
  progress: RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER,
};

const ASSESSMENT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const RUN_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** The real runtime control owner, so a label change in it is caught here instead of hidden behind a stub. */
function realControls(paused: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={client}>
      <AssessmentRuntimeControls
        assessmentId={ASSESSMENT_ID}
        lifecycleState={
          paused ? ASSESSMENT_LIFECYCLE_STATES.PAUSED : ASSESSMENT_LIFECYCLE_STATES.ACTIVE
        }
        executionState={
          paused ? AGENT_EXECUTION_STATES.PAUSED : AGENT_EXECUTION_STATES.RUNNING
        }
        targetRunId={RUN_ID}
      />
    </QueryClientProvider>
  );
}

function mount(props: Partial<React.ComponentProps<typeof AuditProgressPanel>> = {}) {
  act(() => setAppLocale("en"));
  return render(<AuditProgressPanel items={[READY, RUNNING]} {...props} />);
}

test("deriveAuditRunState: complete beats paused, paused beats failure, failure beats waiting beats running", () => {
  assert.equal(deriveAuditRunState([READY], true), AUDIT_RUN_STATES.COMPLETE);
  assert.equal(deriveAuditRunState([READY, FAILED], true), AUDIT_RUN_STATES.PAUSED);
  assert.equal(deriveAuditRunState([READY, FAILED, WAITING], false), AUDIT_RUN_STATES.ATTENTION);
  assert.equal(deriveAuditRunState([READY, WAITING], false), AUDIT_RUN_STATES.WAITING);
  assert.equal(deriveAuditRunState([READY, RUNNING, WAITING], false), AUDIT_RUN_STATES.RUNNING);
  assert.equal(deriveAuditRunState([], false), AUDIT_RUN_STATES.RUNNING);
});

test("Figma 77: a running audit shows the count banner, a progressbar, the state and one card per rule", () => {
  const view = mount();
  const section = view.querySelector('[data-component="AuditProgressPanel"]');
  assert.ok(section, "panel region");
  assert.equal(section.getAttribute("data-run-state"), AUDIT_RUN_STATES.RUNNING);
  const text = view.textContent ?? "";
  assert.match(text, /1 \/ 2/);
  assert.match(text, /results ready/);
  assert.ok(byText(view, "h3", "Running"), "state heading");
  assert.match(text, /Completed results can be opened now/);
  const bar = view.querySelector('[role="progressbar"]');
  assert.ok(bar, "progress bar");
  assert.equal(bar.getAttribute("aria-valuenow"), "1");
  assert.equal(bar.getAttribute("aria-valuemax"), "2");
  assert.ok(byText(view, "h3", "Current run"), "current run section");
  const cards = [...view.querySelectorAll("li")].map((li) => li.textContent ?? "");
  assert.equal(cards.length, 2);
  assert.match(cards[0], /Account-log retention/);
  assert.match(cards[0], /Result ready/);
  assert.match(cards[1], /Removal requests/);
  assert.match(cards[1], /Investigating/);
  assert.match(text, /Other rules retain their existing results\./);
  assert.ok(byText(view, "h3", "Results appear as each evaluation finishes"));
});

test("Figma 77: View result is offered only for a ready rule and passes its decision id", () => {
  const opened: string[] = [];
  const view = mount({ onViewResult: (id) => opened.push(id) });
  const open = [...view.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "View result",
  );
  assert.equal(open.length, 1);
  click(open[0]);
  assert.deepEqual(opened, ["dec-1"]);
  assert.ok(open[0].closest("li")?.textContent?.includes("Account-log retention"));
});

test("Figma 77A: a paused audit says Paused, keeps finished results and hosts the real Continue assessment control", async () => {
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: {
      state: ASSESSMENT_RUNTIME_CONTROL_STATES.stopped,
      targetRunId: RUN_ID,
      requestId: null,
    },
  });
  try {
    const view = mount({
      paused: true,
      runtimeControls: realControls(true),
      onViewResult: () => {},
    });
    await settle();
    const section = view.querySelector('[data-component="AuditProgressPanel"]');
    assert.equal(section?.getAttribute("data-run-state"), AUDIT_RUN_STATES.PAUSED);
    assert.ok(byText(view, "h3", "Paused"));
    const text = view.textContent ?? "";
    assert.match(text, /Progress saved\. Continue the assessment to finish the remaining rules\./);
    assert.ok(byText(view, "h3", "Continue where you left off"));
    assert.match(text, /Completed results remain available/);
    // The vocabulary is Stop / Continue assessment everywhere; no Resume or checkpoint wording survives.
    assert.doesNotMatch(text, /Resume|Resuming|checkpoint|thread/i);
    const control = view.querySelector<HTMLButtonElement>('[data-runtime-action="continue"]');
    assert.ok(control, "runtime control stays reachable");
    assert.equal(control.textContent?.trim(), "Continue assessment");
    // The finished rule is still listed with its result action while paused.
    assert.ok(byText(view, "button", "View result"));
    // Work that was in flight is labelled Paused on its card, finished work keeps its result.
    const cards = [...view.querySelectorAll("li")].map((li) => li.textContent ?? "");
    assert.match(cards[0], /Result ready/);
    assert.match(cards[1], /Removal requests/);
    assert.match(cards[1], /Paused/);
    assert.doesNotMatch(cards[1], /Investigating/);
    // Nothing is shown as actively working while paused.
    assert.equal(view.querySelector('[data-slot="audit-run-spinner"]'), null);
  } finally {
    stub.restore();
  }
});

test("a running audit hosts the real Stop control, in the same vocabulary as the interaction bar", async () => {
  const stub = installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/runtime/control`]: {
      state: ASSESSMENT_RUNTIME_CONTROL_STATES.running,
      targetRunId: RUN_ID,
      requestId: null,
    },
  });
  try {
    const view = mount({ runtimeControls: realControls(false) });
    await settle();
    const control = view.querySelector<HTMLButtonElement>('[data-runtime-action="stop"]');
    assert.ok(control);
    assert.equal(control.textContent?.trim(), "Stop");
    assert.doesNotMatch(view.textContent ?? "", /Pause|Resume/);
  } finally {
    stub.restore();
  }
});

test("attention and waiting runs give their own next-step guidance, not the 'results appear' running copy", () => {
  const attention = mount({ items: [READY, FAILED] });
  assert.ok(byText(attention, "h3", "Some rules need a retry"));
  assert.equal(byText(attention, "h3", "Results appear as each evaluation finishes"), null);
  const waiting = mount({ items: [READY, WAITING] });
  assert.ok(byText(waiting, "h3", "Your input is needed"));
  assert.equal(byText(waiting, "h3", "Results appear as each evaluation finishes"), null);
});

test("a running audit shows a working indicator that is hidden from assistive tech", () => {
  const view = mount();
  const spinner = view.querySelector('[data-slot="audit-run-spinner"]');
  assert.ok(spinner);
  assert.equal(spinner.getAttribute("aria-hidden"), "true");
});

test("a failed rule offers Retry per rule, blocks duplicate retries while one is pending, and keeps completed results", () => {
  const retried: string[] = [];
  const view = mount({ items: [READY, FAILED], onViewResult: () => {}, onRetryRule: (id) => retried.push(id) });
  assert.ok(byText(view, "h3", "Needs attention"));
  const retry = byText<HTMLButtonElement>(view, "button", /^Retry/);
  assert.ok(retry);
  assert.equal(retry.disabled, false);
  click(retry);
  assert.deepEqual(retried, ["Rule-6"]);
  assert.ok(byText(view, "button", "View result"), "completed result stays reachable");

  const pending = mount({ items: [READY, FAILED], retrying: true, onRetryRule: () => {} });
  assert.equal(byText<HTMLButtonElement>(pending, "button", /^Retry/)?.disabled, true);
});

test("a rule waiting for the customer is announced in its own status, not as running", () => {
  const view = mount({ items: [READY, WAITING] });
  assert.ok(byText(view, "h3", "Waiting for your input"));
  assert.match(view.textContent ?? "", /Waiting for your input/);
});

test("a completed audit reports completion and no longer says results are still arriving", () => {
  const view = mount({ items: [READY], onViewFindings: () => {} });
  assert.ok(byText(view, "h3", "Complete"));
  assert.ok(byText(view, "h3", "Evaluations finished"));
  assert.equal(view.querySelector('[data-slot="audit-run-spinner"]'), null);
});

test("Back to findings exists only when the page can open the findings tab", () => {
  let opened = 0;
  const withHandler = mount({ onViewFindings: () => (opened += 1) });
  click(byText(withHandler, "button", "Back to findings"));
  assert.equal(opened, 1);
  const without = mount();
  assert.equal(byText(without, "button", "Back to findings"), null);
});

test("no rules means no panel", () => {
  const view = mount({ items: [] });
  assert.equal(view.querySelector('[data-component="AuditProgressPanel"]'), null);
});

test("the panel is localized for Vietnamese", () => {
  const view = mount();
  act(() => setAppLocale("vi"));
  const vi = render(<AuditProgressPanel items={[READY, RUNNING]} onViewFindings={() => {}} />);
  const text = vi.textContent ?? "";
  assert.match(text, /kết quả sẵn sàng/);
  assert.match(text, /Đang chạy/);
  assert.match(text, /Lượt chạy hiện tại/);
  assert.match(text, /Quay lại kết luận/);
  assert.doesNotMatch(text, /Current run|Back to findings/);
  void view;
  act(() => setAppLocale("en"));
});
