import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AGENT_EXECUTION_STATES as EXEC,
  ASSESSMENT_LIFECYCLE_STATES as LIFE,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_GAP_KINDS,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";

// The DOM globals must exist before the UI primitives (base-ui select) are loaded.
import { click, installFetch, render, settle } from "./support/dom.ts";
import { STATUS_BADGE_TONES } from "../src/components/atoms/status-badge.tsx";
import { ConversationCompletionTurn } from "../src/features/assessment-runtime/components/molecules/conversation-completion-turn.tsx";
import { ConversationDecisionTurn } from "../src/features/assessment-runtime/components/molecules/conversation-decision-turn.tsx";
import { AssessmentReportView } from "../src/features/assessment-runtime/components/organisms/assessment-report-view.tsx";
import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list.tsx";
import {
  COMPLIANCE_OUTCOME_TONES,
  CRITERION_OUTCOME_BADGE_VARIANTS,
} from "../src/features/assessment-runtime/config/finding-outcome.config.ts";
import {
  CONVERSATION_TURN_KINDS as KIND,
  type CompletionTurn,
  type DecisionTurn,
} from "../src/features/assessment-runtime/types/conversation.types.ts";
import { projectConversation } from "../src/features/assessment-runtime/utils/conversation-projection.ts";
import { assessmentDomainKeys } from "../src/lib/api/assessment-domain-queries.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import {
  ASSESSMENT_ID,
  EVIDENCE_ID,
  detail,
  events,
} from "./support/assessment-conversation-fixtures.ts";
import { v3ReportFixture } from "./support/assessment-report-v3-fixture.ts";

/**
 * LCSP-442: a rule the auditor could not settle from the evidence ends as an honest INSUFFICIENT_EVIDENCE result.
 * These tests pin how the customer UI shows it: its own label and tone (never a pass, never a violation, never a
 * generic "undetermined"), the gap behind each undetermined criterion, and the counts that must add up.
 * Behavior only: text, tone, structure.
 */
const REPOSITORY = { fullName: "acme/notice-service", commit: "c14f518" };
const GAP_TEXT = "The retention period configured outside this repository.";
const ATTEMPT_TEXT = "Searched the repository for retention settings.";
const RAW_TOKENS =
  /INSUFFICIENT_EVIDENCE|NOT_DETERMINED|NOT_OBSERVABLE|NOT_FOUND/;

const withClient = (node: React.ReactElement) => (
  <QueryClientProvider
    client={
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, gcTime: Infinity },
          mutations: { gcTime: Infinity },
        },
      })
    }
  >
    {node}
  </QueryClientProvider>
);

/** Projects a completed assessment whose single rule ended in an insufficient-evidence result. */
function completedProjection() {
  return projectConversation({
    assessmentId: ASSESSMENT_ID,
    events: [
      events.lifecycle(1, 0, LIFE.PREPARING, LIFE.ACTIVE),
      events.execution(2, 0, EXEC.QUEUED, EXEC.RUNNING),
      events.decision(10, 40),
      events.lifecycle(11, 50, LIFE.ACTIVE, LIFE.FINALIZING),
      events.lifecycle(12, 60, LIFE.FINALIZING, LIFE.COMPLETE),
    ],
    detail: detail({
      lifecycle: LIFE.COMPLETE,
      execution: EXEC.SUCCEEDED,
      decisions: true,
      insufficientEvidence: true,
      artifact: true,
    }),
    requests: [],
    repository: REPOSITORY,
  });
}

const decisionTurnOf = (projection: ReturnType<typeof completedProjection>) => {
  const turn = projection.turns.find(
    (candidate): candidate is DecisionTurn => candidate.kind === KIND.DECISION,
  );
  assert.ok(turn, "the accepted abstention is projected as a decision turn");
  return turn;
};

beforeEach(() => setAppLocale("en"));
afterEach(() => setAppLocale("en"));

describe("INSUFFICIENT_EVIDENCE customer UI", () => {
  it("status maps give the result a warning tone and a criterion the neutral style, never success/danger", () => {
    assert.equal(
      COMPLIANCE_OUTCOME_TONES[
        RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE
      ],
      STATUS_BADGE_TONES.warning,
    );
    // Every criterion outcome has an explicit style, and an undetermined criterion is not styled as a failure.
    for (const outcome of Object.values(RULE_DECISION_CRITERION_OUTCOMES))
      assert.ok(CRITERION_OUTCOME_BADGE_VARIANTS[outcome], outcome);
    assert.notEqual(
      CRITERION_OUTCOME_BADGE_VARIANTS[
        RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED
      ],
      CRITERION_OUTCOME_BADGE_VARIANTS[
        RULE_DECISION_CRITERION_OUTCOMES.NOT_MET
      ],
    );
  });

  it("the completion turn counts the abstention on its own, not as compliant, non-compliant or not-applicable", () => {
    const completion = completedProjection().turns.at(-1);
    assert.ok(completion && completion.kind === KIND.COMPLETION);
    assert.equal(completion.evaluated, 1);
    assert.equal(completion.insufficientEvidence, 1);
    assert.equal(completion.compliant, 0);
    assert.equal(completion.nonCompliant, 0);
    assert.equal(completion.notApplicable, 0);
  });

  it("the completion message names the rules that could not be settled in EN and VI", () => {
    const completion = completedProjection().turns.at(-1) as CompletionTurn;
    // No report actions: they need their own queries and are not under test here.
    const turn = { ...completion, reportArtifactId: null };

    setAppLocale("en");
    const en = render(withClient(<ConversationCompletionTurn turn={turn} />));
    assert.match(en.textContent ?? "", /1 with insufficient evidence/);
    assert.doesNotMatch(en.textContent ?? "", RAW_TOKENS);

    setAppLocale("vi");
    const vi = render(withClient(<ConversationCompletionTurn turn={turn} />));
    assert.match(vi.textContent ?? "", /1 chưa đủ chứng cứ/);

    // A run with nothing unsettled says nothing about it.
    setAppLocale("en");
    const plain = render(
      withClient(
        <ConversationCompletionTurn
          turn={{ ...turn, insufficientEvidence: 0, nonCompliant: 1 }}
        />,
      ),
    );
    assert.doesNotMatch(plain.textContent ?? "", /insufficient evidence/i);
  });

  for (const [locale, outcome, kind, missing] of [
    [
      "en",
      /Insufficient evidence/,
      /Cannot be seen in the source code/,
      /What could not be established/,
    ],
    [
      "vi",
      /Chưa đủ chứng cứ/,
      /Không thể quan sát từ mã nguồn/,
      /Điều chưa thể xác lập/,
    ],
  ] as const)
    it(`the rule card shows the ${locale} badge, the missing information and the criterion gap without raw codes`, async () => {
      setAppLocale(locale);
      const projection = completedProjection();
      const stub = installFetch({
        [`GET /api/assessments/${ASSESSMENT_ID}`]: detail({
          decisions: true,
          insufficientEvidence: true,
        }),
      });
      try {
        const view = render(
          withClient(
            <ConversationDecisionTurn turn={decisionTurnOf(projection)} />,
          ),
        );
        await settle();

        const badge = view.querySelector(
          '[data-slot="compliance-outcome-badge"]',
        );
        assert.ok(badge, "the compliance badge is rendered");
        assert.match(badge.textContent ?? "", outcome);
        assert.equal(
          badge.getAttribute("data-tone"),
          STATUS_BADGE_TONES.warning,
        );

        // The key fact is visible beside the verdict, without opening any drawer.
        const summary = view.querySelector(
          '[data-slot="insufficient-evidence-gaps"]',
        );
        assert.ok(
          summary,
          "the missing information is shown beside the verdict",
        );
        assert.match(summary.textContent ?? "", missing);
        assert.ok((summary.textContent ?? "").includes(GAP_TEXT));

        // The criterion carries the full gap: kind, what was missing and what was checked.
        const notice = view.querySelector('[data-slot="criterion-gap-notice"]');
        assert.ok(notice, "the undetermined criterion shows its gap");
        assert.match(notice.textContent ?? "", kind);
        assert.ok((notice.textContent ?? "").includes(GAP_TEXT));
        assert.ok((notice.textContent ?? "").includes(ATTEMPT_TEXT));

        // Nothing technical reaches the customer.
        assert.doesNotMatch(view.textContent ?? "", RAW_TOKENS);
      } finally {
        stub.restore();
      }
    });

  describe("findings list", () => {
    const ready = JSON.parse(
      readFileSync(
        new URL(
          "../src/public/assets/mocks/selected-rule-audit-ready-detail.json",
          import.meta.url,
        ),
        "utf8",
      ),
    );

    /** A finding the auditor could not settle: one NOT_DETERMINED criterion with its gap. */
    function abstentionTurn(assessmentRuleId: string, concept: string) {
      const base = structuredClone(ready.case.decisions[0]);
      base.decisionId = `decision-${assessmentRuleId}`;
      base.assessmentRuleId = assessmentRuleId;
      base.decision.assessmentRuleId = assessmentRuleId;
      base.decision.compliance =
        RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
      base.decision.rationale =
        "The retention duty could not be settled from the repository alone.";
      base.decision.references = [
        {
          type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
          evidenceId: EVIDENCE_ID,
        },
      ];
      base.decision.criteria = [
        {
          criterionId: "C-1",
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
          rationale:
            "The retention job is not part of the inspected repository.",
          references: base.decision.references,
          gap: {
            kind: RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
            missingInformation: GAP_TEXT,
            attempts: [ATTEMPT_TEXT],
          },
        },
      ];
      return {
        kind: KIND.DECISION,
        id: `decision:${assessmentRuleId}`,
        sequence: 1,
        at: "2026-10-11T10:00:00.000Z",
        decisionId: base.decisionId,
        assessmentRuleId,
        concept,
        record: base,
      } as never;
    }

    it("lists the abstention with its own label and warning tone, and its detail explains the gap", async () => {
      const stub = installFetch({});
      try {
        const view = render(
          withClient(
            <FindingList
              turns={[abstentionTurn("Rule-1", "Account-log retention")]}
            />,
          ),
        );
        await settle();

        const row = view.querySelector("ul button");
        assert.ok(row, "the finding row is rendered");
        assert.match(row.textContent ?? "", /Insufficient evidence/);
        assert.equal(
          row
            .querySelector('[data-component="StatusBadge"]')
            ?.getAttribute("data-tone"),
          STATUS_BADGE_TONES.warning,
        );
        click(row);

        const panel = view.querySelector('[data-slot="finding-detail-panel"]');
        assert.ok(panel, "the detail panel is rendered");
        // Its own verdict wording, not the generic undetermined one.
        assert.match(
          panel.textContent ?? "",
          /could not be established from the available evidence/,
        );
        const notice = panel.querySelector(
          '[data-slot="criterion-gap-notice"]',
        );
        assert.ok(notice, "the gap behind the undetermined criterion is shown");
        assert.ok((notice.textContent ?? "").includes(GAP_TEXT));
        assert.ok((notice.textContent ?? "").includes(ATTEMPT_TEXT));
        assert.doesNotMatch(view.textContent ?? "", RAW_TOKENS);
      } finally {
        stub.restore();
      }
    });
  });

  describe("final report (V3)", () => {
    const IDS = {
      artifactId: "660e8400-e29b-41d4-a716-446655440102",
      assessmentId: "550e8400-e29b-41d4-a716-446655440102",
      snapshotId: "770e8400-e29b-41d4-a716-446655440101",
      legalSourceVersionId: "880e8400-e29b-41d4-a716-446655440102",
      ruleSetVersionId: "990e8400-e29b-41d4-a716-446655440102",
      factId: "11111111-1111-4111-8111-111111111111",
      evidenceId: "22222222-2222-4222-8222-222222222222",
      commitSha: "a".repeat(40),
      sha256: `sha256:${"b".repeat(64)}`,
    };

    it("omits the generated partial-report paragraph while retaining other narrative summaries", () => {
      const fixture = v3ReportFixture(IDS);
      const generatedSummary =
        "Compliance assessment report generated from 5 of 194 evaluated rules (2 compliant, 1 non-compliant, 1 not applicable, 1 not determined (insufficient evidence)). Remaining rules had not completed evaluation when generated.";

      // Stored artifacts can contain either generated coverage counts or a substantive narrative.
      const report = {
        ...fixture,
        boundedNarrative: {
          ...fixture.boundedNarrative,
          summary: generatedSummary,
        },
      };
      assert.doesNotMatch(
        html(report),
        /Remaining rules had not completed evaluation/,
      );

      report.boundedNarrative.summary =
        "The assessment found gaps in retention controls.";
      assert.match(
        html(report),
        /The assessment found gaps in retention controls/,
      );
    });

    /** Turns the fixture's violated rule into one the auditor could not settle, the way the API stores it. */
    function abstain(report: ReturnType<typeof v3ReportFixture>) {
      const gap = {
        kind: RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
        missingInformation: GAP_TEXT,
        attempts: [ATTEMPT_TEXT],
      };
      const rule = report.ruleDetails[0]!;
      report.outcomeSummary = {
        totalRules: 1,
        applicableCompliant: 0,
        applicableNonCompliant: 0,
        // Additive field of the stored summary; absent from reports written before the outcome existed.
        insufficientEvidence: 1,
        notApplicable: 0,
      } as typeof report.outcomeSummary;
      rule.decision.compliance =
        RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
      rule.decision.criteria = [
        {
          ...rule.decision.criteria[0]!,
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
          gap,
        } as (typeof rule.decision.criteria)[number],
      ];
      rule.criteriaDecisions = [
        {
          ...rule.criteriaDecisions[0]!,
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
          gap,
        } as (typeof rule.criteriaDecisions)[number],
      ];
      report.boundedActionPlan.items[0]!.priority = "MEDIUM";
    }

    function html(report: ReturnType<typeof v3ReportFixture>) {
      const client = new QueryClient({
        defaultOptions: { queries: { staleTime: Infinity, retry: false } },
      });
      client.setQueryData(assessmentDomainKeys.detail(IDS.assessmentId), {
        case: {
          artifacts: [
            {
              artifactId: IDS.artifactId,
              kind: "FINAL_REPORT",
              lifecycleState: "ACTIVE",
              ruleSetVersionId: IDS.ruleSetVersionId,
              repositorySnapshotId: IDS.snapshotId,
              repositoryCommit: IDS.commitSha,
              caseRevision: 1,
              contentSha256: "c".repeat(64),
              sizeBytes: 1024,
              createdAt: "2026-12-05T00:00:00Z",
            },
          ],
        },
      });
      client.setQueryData(
        ["assessment", IDS.assessmentId, "report", IDS.artifactId],
        report,
      );
      return renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <AssessmentReportView
            assessmentId={IDS.assessmentId}
            artifactId={IDS.artifactId}
            embedded
          />
        </QueryClientProvider>,
      );
    }

    it("hides serialized criterion statements while retaining each gap and its explanation", () => {
      const report = v3ReportFixture(IDS);
      abstain(report);
      const criterion = report.ruleDetails[0]!.criteriaDecisions[0]!;
      // Historical decisions can carry the serialized requirement in place of a criterion title.
      criterion.statement =
        'LegalRequirement: src-internal\nProposition: Retain system logs.\nApplicability logic: {"version":1}\nSource binding: ["internal-source"]';
      criterion.rationale = "The pinned provision does not specify a duration.";
      const output =
        html(report).split('data-slot="report-undetermined-criteria"')[1] ?? "";
      assert.doesNotMatch(
        output,
        /LegalRequirement:|Applicability logic:|Source binding:/,
      );
      assert.match(output, /The pinned provision does not specify a duration/);
      assert.ok(output.includes(GAP_TEXT));
      assert.ok(output.includes(ATTEMPT_TEXT));

      criterion.statement = "Retention duration is configured.";
      assert.match(html(report), /Retention duration is configured/);
    });

    for (const [locale, label, undetermined, cleanClaim, criteria] of [
      [
        "en",
        "Insufficient evidence",
        "but some obligations could not be determined from the available evidence",
        "No non-compliant obligations were recorded in the assessed scope.",
        "Criteria that could not be determined",
      ],
      [
        "vi",
        "Chưa đủ chứng cứ",
        "một số nghĩa vụ chưa đủ chứng cứ để kết luận",
        "Chưa ghi nhận nghĩa vụ không đáp ứng trong phạm vi đã đánh giá.",
        "Các tiêu chí chưa xác định được",
      ],
    ] as const)
      it(`an insufficient-evidence rule is labelled, counted, explained and never reported as clean (${locale})`, () => {
        setAppLocale(locale);
        const report = v3ReportFixture(IDS);
        abstain(report);
        const output = html(report);

        // Its own label in the rule header (never "not applicable") and in the summary tile.
        assert.ok(
          output.includes(`<span>·</span><span>${label}</span>`),
          "the rule header names the result",
        );
        assert.ok(
          output.includes("text-amber-600"),
          "the summary tile counts it",
        );
        // The summary must not claim a clean result while a rule is unsettled.
        assert.ok(
          output.includes(undetermined),
          "summary admits the undetermined rule",
        );
        assert.ok(
          !output.includes(cleanClaim),
          "the unconditional clean statement is not shown",
        );
        // What could not be established and what was checked stay visible for the customer to judge.
        assert.ok(output.includes(criteria));
        assert.ok(output.includes(GAP_TEXT));
        assert.ok(output.includes(ATTEMPT_TEXT));
        assert.doesNotMatch(output, RAW_TOKENS);
      });

    it("a report without unsettled rules keeps its four-tile summary and shows no insufficient-evidence wording", () => {
      setAppLocale("en");
      const report = v3ReportFixture(IDS);
      report.outcomeSummary = {
        totalRules: 1,
        applicableCompliant: 1,
        applicableNonCompliant: 0,
        notApplicable: 0,
      } as typeof report.outcomeSummary;
      report.ruleDetails[0]!.decision.compliance =
        RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT;
      const output = html(report);

      assert.ok(output.includes("sm:grid-cols-4"));
      assert.ok(!output.includes("sm:grid-cols-5"));
      assert.ok(!output.includes("Insufficient evidence"));
      assert.ok(
        output.includes(
          "No non-compliant obligations were recorded in the assessed scope.",
        ),
      );
    });
  });
});
