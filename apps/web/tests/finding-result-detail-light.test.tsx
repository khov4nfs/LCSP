import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import { byText, click, render } from "./support/dom.ts";

/**
 * LCSP-426 P6.B/C: Figma `78 Selected-Rule Audit · Result Detail`. The findings master-detail shows the rule name,
 * its outcome and evidence per row, and a detail with the outcome, applicability and linked evidence count.
 * Behavior only: text, roles, order, selection state.
 */
const ready = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-ready-detail.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

function turn(
  assessmentRuleId: string,
  concept: string | null,
  compliance: "COMPLIANT" | "NON_COMPLIANT",
  evidenceRefs: number,
) {
  const base = structuredClone(ready.case.decisions[0]);
  base.decisionId = `decision-${assessmentRuleId}`;
  base.assessmentRuleId = assessmentRuleId;
  base.decision.assessmentRuleId = assessmentRuleId;
  base.decision.compliance = compliance;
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
    concept,
    record: base,
  } as never;
}

function mount(turns: never[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <FindingList turns={turns} />
    </QueryClientProvider>,
  );
}

beforeEach(() => setAppLocale("en"));
afterEach(() => setAppLocale("en"));

const rows = (root: HTMLElement) => [...root.querySelectorAll("ul button")];

describe("Figma 78 findings navigator", () => {
  it("names each row by its rule concept (falling back to the rule id) and shows the outcome beside it", () => {
    const root = mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", null, "COMPLIANT", 3),
    ]);
    const [first, second] = rows(root);
    assert.match(first.textContent ?? "", /Account-log retention/);
    assert.doesNotMatch(first.textContent ?? "", /Rule-1/);
    assert.match(first.textContent ?? "", /Non-compliant/);
    assert.match(second.textContent ?? "", /Rule-2/);
    assert.equal(
      second.querySelector('[data-component="StatusBadge"]')?.textContent,
      "Compliant",
    );
    assert.equal(
      first.querySelector('[data-component="StatusBadge"]')?.getAttribute("data-tone"),
      "danger",
    );
    assert.equal(
      second.querySelector('[data-component="StatusBadge"]')?.getAttribute("data-tone"),
      "success",
    );
  });

  it("lists the applicable rules under a titled navigator and states no count when nothing is hidden", () => {
    const root = mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    assert.ok(byText(root, "h2", /Applicable rules/));
    assert.doesNotMatch(root.textContent ?? "", /Showing \d+ of \d+ findings/);
  });

  it("states how many findings are shown out of all decisions when non-applicable ones are hidden", () => {
    const hidden = turn("Rule-3", "Not relevant", "COMPLIANT", 0) as {
      record: { decision: { applicability: string } };
    };
    hidden.record.decision.applicability = RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
    const root = mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
      hidden as never,
    ]);
    assert.equal(rows(root).length, 2);
    assert.match(root.textContent ?? "", /Showing 2 of 3 findings/);
    setAppLocale("vi");
    const vi = mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      hidden as never,
    ]);
    assert.match(vi.textContent ?? "", /Hiển thị 1 trên 2 kết luận/);
  });

  it("selecting another row moves the detail to that rule and keeps one selected row", () => {
    const root = mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    assert.equal(rows(root)[0]!.getAttribute("aria-current"), "true");
    click(rows(root)[1]!);
    assert.equal(rows(root)[1]!.getAttribute("aria-current"), "true");
    assert.equal(rows(root)[0]!.getAttribute("aria-current"), null);
    assert.equal(
      root.querySelector('[data-slot="legal-rule-output"]')?.getAttribute("data-decision-id"),
      "decision-Rule-2",
    );
  });
});

describe("Figma 78 result detail", () => {
  it("states the outcome with the Light status badge and keeps applicability distinct from compliance", () => {
    const root = mount([turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2)]);
    const detail = root.querySelector('[data-slot="legal-rule-output"]')!;
    const outcome = detail.querySelector('[data-slot="compliance-outcome-badge"]')!;
    assert.match(outcome.textContent ?? "", /Non-compliant/);
    assert.equal(outcome.getAttribute("data-tone"), "danger");
    // Applicability is its own statement, separate from the compliance outcome.
    assert.match(detail.textContent ?? "", /Applicable · 2 linked evidence items/);
  });

  it("reports a single linked evidence item in the singular and a compliant outcome with the success tone", () => {
    const root = mount([turn("Rule-2", "Privacy notice", "COMPLIANT", 1)]);
    const detail = root.querySelector('[data-slot="legal-rule-output"]')!;
    assert.match(detail.textContent ?? "", /Applicable · 1 linked evidence item(?!s)/);
    assert.equal(
      detail.querySelector('[data-slot="compliance-outcome-badge"]')?.getAttribute("data-tone"),
      "success",
    );
  });

  it("keeps the legal source, evidence and reasoning reachable as buttons", () => {
    const root = mount([turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2)]);
    const detail = root.querySelector('[data-slot="legal-rule-output"]')!;
    for (const label of [/View evidence/, /Original legal text/, /How we reached this conclusion/]) {
      assert.ok(byText(detail, "button", label), `button ${label}`);
    }
  });

  it("is localized for Vietnamese", () => {
    setAppLocale("vi");
    const root = mount([turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2)]);
    const text = root.textContent ?? "";
    assert.match(text, /Quy tắc áp dụng/);
    assert.doesNotMatch(text, /Applicable rules|linked evidence/);
  });
});
