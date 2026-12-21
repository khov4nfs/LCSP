import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { RULE_AUDIT_DISPATCH_STATES, RULE_AUDIT_PROGRESS_STATES, RULE_AUDIT_STATUSES } from "@lcsp/contracts/assessment-domain";
import { render, click, byText } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { AuditProgressPanel } from "../src/features/assessment-runtime/components/molecules/audit-progress-panel.tsx";
import { PREVIOUS_RESULT_KINDS } from "../src/features/assessment-runtime/config/rule-selection.config.ts";
import {
  AUDIT_RUN_STATES,
  deriveAuditRunState,
} from "../src/features/assessment-runtime/utils/audit-run-state.ts";

/**
 * LCSP-426 P6.B/C: selected-rule audit request & progress (Figma 77, 77A). Behavior only: roles, text, aria, state.
 * The Pause / Resume control now lives in the page header (hosted by RuleAuditPicker), not in this panel.
 */
const READY = {
  assessmentRuleId: "Rule-1",
  concept: "Account-log retention",
  progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
  decisionId: "dec-1",
  previousResult: PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
};
const RUNNING = {
  assessmentRuleId: "Rule-5",
  concept: "Removal requests",
  progress: RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
  previousResult: PREVIOUS_RESULT_KINDS.COMPLIANT,
};
const FAILED = {
  assessmentRuleId: "Rule-6",
  concept: "User consent",
  progress: RULE_AUDIT_PROGRESS_STATES.FAILED,
  previousResult: PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
};
const WAITING = {
  assessmentRuleId: "Rule-7",
  concept: "Account data storage",
  progress: RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER,
  previousResult: PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION,
};

function mount(props: Partial<React.ComponentProps<typeof AuditProgressPanel>> = {}) {
  act(() => setAppLocale("en"));
  return render(<AuditProgressPanel items={[READY, RUNNING]} {...props} />);
}

// A cancelled audit can still contain rule items waiting for an answer.
test("cancelled audit overrides stale waiting and investigating rules", () => {
  const view = mount({
    currentRunOnly: true,
    items: [READY, WAITING, RUNNING, FAILED],
    requestStatus: RULE_AUDIT_STATUSES.CANCELLED,
    onRetryRule: () => assert.fail("A cancelled rule cannot be retried from its card"),
    onReviewResult: () => undefined,
  });
  assert.match(view.querySelector('[role="status"]')?.textContent ?? "", /Cancelled/);
  // Finished results remain reviewable while unfinished cards show cancellation.
  assert.equal(view.querySelectorAll("li").length, 4);
  assert.equal(view.querySelectorAll("li")[1]?.textContent?.includes("Cancelled"), true);
  assert.ok(byText(view, "button", "Review result"));
  assert.equal(view.querySelector(".animate-spin, .animate-pulse"), null);
});

test("progress shows the current run directly without a second tab list", () => {
  const view = mount();
  const progress = view.querySelector('[role="progressbar"]');
  const current = byText(view, "h3", "Current run");
  assert.ok(progress && current);
  assert.ok(progress.compareDocumentPosition(current) & 4);
  assert.equal(view.querySelector('[role="tablist"]'), null);
  assert.equal(byText(view, "button", "View progress"), null);
});

test("current run cards show published context and link to the pinned provision", () => {
  const href = "/laws/doc?locator=art-7%3A%3Acl-5&assessmentId=assessment";
  const view = mount({
    currentRunOnly: true,
    requestStatus: RULE_AUDIT_STATUSES.RUNNING,
    items: [READY, {
      ...RUNNING,
      legalReferences: [{ label: "Article 7, Clause 5", href }],
      qualifiers: ["Mandatory information"],
      investigationGoals: ["Inspect public disclosures"],
    }],
  });
  // Current-run mode announces the state and individual counts in its compact header.
  const status = view.querySelector('[role="status"]')?.textContent ?? "";
  assert.match(status, /Running/);
  assert.match(status, /Ready:\s*1/);
  assert.match(view.textContent ?? "", /Mandatory information/);
  assert.match(view.textContent ?? "", /Inspect public disclosures/);
  assert.equal(byText<HTMLAnchorElement>(view, "a", "Article 7, Clause 5")?.getAttribute("href"), href);
});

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
  assert.match(cards[0], /Ready/);
  assert.match(cards[1], /Removal requests/);
  assert.match(cards[1], /Running/);
  assert.match(text, /Other rules retain their existing results\./);
  assert.ok(byText(view, "h3", "Results appear as each evaluation finishes"));
});

test("Figma 77: every card pairs its Previous result badge with the Current run badge", () => {
  const view = mount({ items: [READY, RUNNING, FAILED, WAITING] });
  const cards = [...view.querySelectorAll("li")].map((li) => li.textContent ?? "");
  assert.equal(cards.length, 4);
  for (const card of cards) {
    assert.match(card, /Previous result/);
    assert.match(card, /Current run/);
  }
  // previous result (left of the arrow) -> current run (right of the arrow), per rule.
  assert.match(cards[0], /Non-compliant.*Ready/);
  assert.match(cards[1], /Compliant.*Running/);
  assert.match(cards[2], /Not requested.*Failed/);
  assert.match(cards[3], /Needs information.*Needs information/);
});

test("Figma 77: Review result is offered only for a ready rule and passes its assessment rule id", () => {
  const opened: string[] = [];
  const view = mount({ onReviewResult: (id) => opened.push(id) });
  const open = [...view.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "Review result",
  );
  assert.equal(open.length, 1);
  click(open[0]);
  // The page resolves the decision itself: the callback receives the rule id, not the decision id.
  assert.deepEqual(opened, ["Rule-1"]);
  assert.ok(open[0].closest("li")?.textContent?.includes("Account-log retention"));
});

test("Figma 77: a rule that is not ready offers View progress only when the page can open it", () => {
  let viewed = 0;
  const view = mount({ onViewProgress: () => (viewed += 1) });
  const progress = [...view.querySelectorAll("button")].filter(
    (button) => button.textContent?.trim() === "View progress",
  );
  assert.equal(progress.length, 1, "only the running rule");
  assert.ok(progress[0].closest("li")?.textContent?.includes("Removal requests"));
  click(progress[0]);
  assert.equal(viewed, 1);
  const without = mount();
  assert.equal(byText(without, "button", "View progress"), null);
});

test("Figma 77A: a paused audit says Paused, keeps finished results and no longer hosts a run control", () => {
  const view = mount({ paused: true, onReviewResult: () => {} });
  const section = view.querySelector('[data-component="AuditProgressPanel"]');
  assert.equal(section?.getAttribute("data-run-state"), AUDIT_RUN_STATES.PAUSED);
  assert.ok(byText(view, "h3", "Paused"));
  const text = view.textContent ?? "";
  assert.match(text, /Progress saved\. Continue the assessment to finish the remaining rules\./);
  assert.ok(byText(view, "h3", "Continue where you left off"));
  assert.match(text, /Completed results remain available/);
  // The Pause / Resume control moved to the page header; the panel must not render one.
  assert.equal(view.querySelector("[data-runtime-action]"), null);
  assert.equal(byText(view, "button", "Resume"), null);
  assert.equal(byText(view, "button", "Pause"), null);
  // The finished rule is still listed with its result action while paused.
  assert.ok(byText(view, "button", "Review result"));
  // Work that was in flight is labelled Paused on its card, finished work keeps its result.
  const cards = [...view.querySelectorAll("li")].map((li) => li.textContent ?? "");
  assert.match(cards[0], /Ready/);
  assert.match(cards[1], /Removal requests/);
  assert.match(cards[1], /Paused/);
  assert.doesNotMatch(cards[1], /Running/);
  // Nothing is shown as actively working while paused.
  assert.equal(view.querySelector('[data-slot="audit-run-spinner"]'), null);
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
  const view = mount({ items: [READY, FAILED], onReviewResult: () => {}, onRetryRule: (id) => retried.push(id) });
  assert.ok(byText(view, "h3", "Needs attention"));
  const retry = byText<HTMLButtonElement>(view, "button", /^Retry/);
  assert.ok(retry);
  assert.equal(retry.disabled, false);
  click(retry);
  assert.deepEqual(retried, ["Rule-6"]);
  assert.ok(byText(view, "button", "Review result"), "completed result stays reachable");

  const pending = mount({ items: [READY, FAILED], retrying: true, onRetryRule: () => {} });
  assert.equal(byText<HTMLButtonElement>(pending, "button", /^Retry/)?.disabled, true);
});

test("a rule waiting for the customer is announced in its own status, not as running", () => {
  const view = mount({ items: [READY, WAITING] });
  assert.ok(byText(view, "h3", "Waiting for your input"));
  const card = [...view.querySelectorAll("li")].map((li) => li.textContent ?? "")[1];
  assert.match(card, /Account data storage/);
  assert.match(card, /Needs information/);
  assert.doesNotMatch(card, /Running/);
});

test("a completed audit reports completion and no longer says results are still arriving", () => {
  const view = mount({ items: [READY], onViewFindings: () => {} });
  assert.ok(byText(view, "h3", "Complete"));
  assert.ok(byText(view, "h3", "Evaluations finished"));
  assert.equal(view.querySelector('[data-slot="audit-run-spinner"]'), null);
  assert.equal(view.querySelector('[role="tablist"]'), null);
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

test("run-level extra actions render beside the next-step buttons, even without findings or preview handlers", () => {
  const view = mount({
    extraActions: <button type="button">Download partial</button>,
  });
  const extra = byText(view, "button", "Download partial");
  assert.ok(extra, "extra action is shown");
  // It lives in the "What happens next" card, not in a rule card.
  assert.equal(extra.closest("li"), null);
  assert.ok(
    extra.closest("div")?.parentElement?.textContent?.includes("Results appear as each evaluation finishes"),
  );
});

test("request status distinguishes queue from preparation without inventing rule progress", () => {
  const pending = { ...RUNNING, progress: RULE_AUDIT_PROGRESS_STATES.QUEUED };
  const queued = mount({ items: [pending], requestStatus: RULE_AUDIT_STATUSES.QUEUED });
  assert.ok(byText(queued, "h3", "Waiting to start"));
  assert.equal(queued.querySelector('[data-slot="audit-run-spinner"]'), null);
  const preparing = mount({ items: [pending], requestStatus: RULE_AUDIT_STATUSES.RUNNING });
  assert.ok(byText(preparing, "h3", "Preparing investigation"));
  assert.match(preparing.textContent ?? "", /Pending/);
  assert.ok(preparing.querySelector('[data-slot="audit-run-spinner"]'));
  assert.equal(deriveAuditRunState([pending, RUNNING], false, RULE_AUDIT_STATUSES.RUNNING), AUDIT_RUN_STATES.RUNNING);
});

test("queued dispatch exposes worker receipt and terminal delivery failures", () => {
  const pending = { ...RUNNING, progress: RULE_AUDIT_PROGRESS_STATES.QUEUED };
  const waiting = mount({ items: [pending], requestStatus: RULE_AUDIT_STATUSES.QUEUED, dispatchState: RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_CAPACITY });
  assert.match(waiting.textContent ?? "", /worker received the request/);
  const blocked = mount({ items: [pending], requestStatus: RULE_AUDIT_STATUSES.QUEUED, dispatchState: RULE_AUDIT_DISPATCH_STATES.BLOCKED });
  assert.ok(byText(blocked, "h3", "Unable to start"));
  assert.equal(blocked.querySelector('[data-slot="audit-run-spinner"]'), null);
});
