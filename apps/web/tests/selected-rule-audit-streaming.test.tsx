import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { renderToStaticMarkup } from "react-dom/server";

import { AuditProgressPanel } from "../src/features/assessment-runtime/components/molecules/audit-progress-panel";
import {
  RULE_RESULT_VARIANTS,
  RuleResultCard,
} from "../src/features/assessment-runtime/components/molecules/rule-result-card";
import { RuleSelectionToolbar } from "../src/features/assessment-runtime/components/molecules/rule-selection-toolbar";
import { SelectableRuleList } from "../src/features/assessment-runtime/components/organisms/selectable-rule-list";
import {
  ACTIVITY_STAGE_STATES,
  StreamingOutputMessage,
} from "../src/features/assessment-runtime/components/organisms/streaming-output-message";
import { PREVIOUS_RESULT_KINDS } from "../src/features/assessment-runtime/config/rule-selection.config";
import { setAppLocale } from "../src/lib/locale";

describe("Selected-rule audit and streaming output components (Frames 76-78, 95)", () => {
  beforeEach(() => {
    setAppLocale("en");
  });

  afterEach(() => {
    setAppLocale("en");
  });

  it("renders the RuleSelectionToolbar overview for empty selection, populated selection, and EN/VI", () => {
    const emptyHtml = renderToStaticMarkup(
      <RuleSelectionToolbar
        selectedCount={0}
        totalCount={8}
        onClearSelection={() => {}}
        onReviewDiscovery={() => {}}
      />,
    );
    assert.match(emptyHtml, /0 of 8 selected/);
    assert.match(emptyHtml, /Select requirements to start a new evaluation./);
    assert.match(emptyHtml, /Review discovery/);
    // Nothing selected: Clear selection is disabled.
    assert.match(emptyHtml, /<button[^>]*disabled=""[^>]*>Clear selection/);

    const activeHtml = renderToStaticMarkup(
      <RuleSelectionToolbar
        selectedCount={2}
        totalCount={8}
        groupSummary="Groups selected: 1/2"
        onClearSelection={() => {}}
      />,
    );
    assert.match(activeHtml, /2 of 8 selected/);
    assert.match(activeHtml, /evaluated independently/);
    assert.ok(activeHtml.includes("Groups selected: 1/2"));
    assert.doesNotMatch(activeHtml, /<button[^>]*disabled=""[^>]*>Clear selection/);
    // Starting the audit belongs to the page header, not the overview banner.
    assert.doesNotMatch(activeHtml, /Run selected rules/);
    assert.doesNotMatch(activeHtml, /Review discovery/);

    setAppLocale("vi");
    const viHtml = renderToStaticMarkup(
      <RuleSelectionToolbar
        selectedCount={2}
        totalCount={8}
        onClearSelection={() => {}}
      />,
    );
    assert.match(viHtml, /Đã chọn 2 trên 8/);
    assert.match(viHtml, /Bỏ chọn/);
  });

  it("renders SelectableRuleList rows, selection state, previous result badge, and missing evidence badge", () => {
    const html = renderToStaticMarkup(
      <SelectableRuleList
        rules={[
          {
            assessmentRuleId: "rule-1",
            concept: "Account-log retention",
            legalReference: "Decree 147 · Art. 27(2)(b)",
            progress: RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED,
            previousResult: PREVIOUS_RESULT_KINDS.COMPLIANT,
            evidenceCount: 2,
          },
          {
            assessmentRuleId: "rule-2",
            concept: "Account verification",
            legalReference: "Decree 147 · Art. 27(3)(b)",
            progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
            previousResult: PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
            evidenceCount: 0,
            decisionId: "dec-2",
          },
          {
            assessmentRuleId: "rule-3",
            concept: "Removal requests",
            legalReference: "Decree 147 · Art. 27(4)",
            progress: RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED,
            previousResult: PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
          },
        ]}
        selectedIds={["rule-1"]}
        onToggleRule={() => {}}
      />,
    );

    assert.match(html, /Account-log retention/);
    assert.match(html, /data-selected="true"/);
    assert.match(html, /2 items/);
    assert.match(html, /Missing evidence/);
    assert.match(html, />Compliant</);
    assert.match(html, />Non-compliant</);
    assert.match(html, />Not requested</);
    // The Evidence column always exists; a rule without a count shows an em dash.
    assert.match(html, /Evidence/);
    assert.match(html, /—/);
    // A rule that already holds a result stays selectable and has no per-row View result.
    assert.doesNotMatch(html, /View result/);
    assert.doesNotMatch(html, /\sdisabled(="")?[\s>]/);
    assert.doesNotMatch(html, /aria-disabled="true"/);
  });

  it("renders AuditProgressPanel with partial completion, independent Review result, and Retry", () => {
    const html = renderToStaticMarkup(
      <AuditProgressPanel
        items={[
          {
            assessmentRuleId: "rule-1",
            concept: "Account-log retention",
            progress: RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
            decisionId: "dec-1",
            previousResult: PREVIOUS_RESULT_KINDS.NON_COMPLIANT,
          },
          {
            assessmentRuleId: "rule-2",
            concept: "Removal requests",
            progress: RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
            previousResult: PREVIOUS_RESULT_KINDS.COMPLIANT,
          },
          {
            assessmentRuleId: "rule-3",
            concept: "User consent",
            progress: RULE_AUDIT_PROGRESS_STATES.FAILED,
            previousResult: PREVIOUS_RESULT_KINDS.NOT_REQUESTED,
          },
        ]}
        onReviewResult={() => {}}
        onRetryRule={() => {}}
      />,
    );

    assert.match(html, /1 \/ 3/);
    assert.match(html, /results ready/);
    assert.match(html, /Review result/);
    assert.doesNotMatch(html, /View result/);
    assert.match(html, /Retry/);
    // Each card pairs the previous verdict with the current-run status.
    assert.match(html, /Previous result/);
    assert.match(html, /Current run/);
    assert.match(html, /motion-reduce:animate-none/);
  });

  it("renders RuleResultCard consistently for prior and current comparison", () => {
    const priorHtml = renderToStaticMarkup(
      <RuleResultCard
        variant={RULE_RESULT_VARIANTS.prior}
        title="Account-log retention"
        statusLabel="Non-compliant"
        outcomeTone="danger"
        rationale="Retention window was missing."
        evidenceCount={1}
      />,
    );
    const currentHtml = renderToStaticMarkup(
      <RuleResultCard
        variant={RULE_RESULT_VARIANTS.current}
        title="Account-log retention"
        statusLabel="Compliant"
        outcomeTone="success"
        rationale="24-month retention verified."
        evidenceCount={2}
      />,
    );

    assert.match(priorHtml, /Previous result/);
    assert.match(priorHtml, /Non-compliant/);
    assert.match(currentHtml, /Current result/);
    assert.match(currentHtml, /Compliant/);
  });

  it("renders StreamingOutputMessage with simulated disclaimer vs real output and ActivityTimeline", () => {
    const simHtml = renderToStaticMarkup(
      <StreamingOutputMessage
        heading="Reading legal context"
        ruleContext="Account-log retention · illustrative assessment"
        streamedText="Checking the legal basis before evaluating compliance…"
        isSimulated
        timeline={{
          activeRuleTitle: "Account-log retention",
          readyCount: 0,
          totalCount: 2,
          stages: [
            {
              id: "s1",
              label: "Read original legal requirement",
              state: ACTIVITY_STAGE_STATES.inProgress,
            },
            {
              id: "s2",
              label: "Assess applicability and evidence",
              state: ACTIVITY_STAGE_STATES.pending,
            },
          ],
        }}
        onViewCurrentFindings={() => {}}
      />,
    );

    assert.match(simHtml, /Simulated output · No live model or repository call/);
    assert.match(simHtml, /Run activity/);
    assert.match(simHtml, /0 of 2 results ready/);
    assert.match(simHtml, /In progress/);
    assert.match(simHtml, /View current findings/);

    const liveHtml = renderToStaticMarkup(
      <StreamingOutputMessage
        heading="Account-log retention"
        ruleContext="Live run"
        streamedText="Evaluating repository retention configuration."
        isSimulated={false}
      />,
    );
    assert.doesNotMatch(
      liveHtml,
      /Simulated output · No live model or repository call/,
    );
  });
});
