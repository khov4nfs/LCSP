import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import {
  HUMAN_FACT_PROPOSAL_STATUSES,
  HUMAN_FACT_GUARD_FAILURES,
} from "@lcsp/contracts/assessment-domain";

import { InformationRequestsPanel } from "../src/features/assessment-runtime/components/organisms/information-requests-panel.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import { click, render } from "./support/dom.ts";

// Figma 83: the Information requests tab is a master-detail (request list beside the "Information required" answer card).
const workspace = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/enterprise-legal-compliance-workspace.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { requests: { requests: Array<Record<string, unknown>> } };

const open = {
  ...workspace.requests.requests[0],
  requestId: "11111111-1111-4111-8111-111111111111",
  assessmentRuleId: "rule-storage",
  status: "OPEN",
  answers: [],
};
const answered = {
  ...open,
  requestId: "22222222-2222-4222-8222-222222222222",
  assessmentRuleId: "rule-consent",
  status: "RESOLVED",
};
const names = new Map([
  ["rule-storage", "Account data storage"],
  ["rule-consent", "User consent"],
]);
const references = new Map([
  ["rule-storage", "Decree 147 · scope clarification"],
]);
const idle = { pending: false, failed: false };
// The request panel receives the assessment pin separately from the request record.
const assessmentId = "55555555-5555-4555-8555-555555555555";

beforeEach(() => setAppLocale("en"));
afterEach(() => setAppLocale("en"));

describe("InformationRequestsPanel (Figma 83)", () => {
  it("lists each request with its rule, legal reference and status beside the open question", () => {
    const root = render(
      <InformationRequestsPanel
        assessmentId={assessmentId}
        requests={[answered, open] as never}
        ruleNames={names}
        ruleReferences={references}
        answerState={idle}
        onAnswer={() => {}}
      />,
    );
    const list = root.querySelector('[data-slot="information-requests-list"]');
    assert.ok(list, "request list card");
    const text = list.textContent ?? "";
    assert.match(text, /Information requests/);
    assert.match(text, /1 open request · linked to a legal obligation/);
    // Open requests come first, answered ones follow.
    assert.ok(
      text.indexOf("Account data storage") < text.indexOf("User consent"),
    );
    assert.match(text, /Decree 147 · scope clarification/);
    assert.match(text, /Needs information/);
    assert.match(text, /Answered/);
    assert.match(text, /How requests are used/);
    assert.match(text, /1 completed responses in this assessment\./);
    const detail = root.querySelector(
      '[data-slot="information-request-detail"]',
    );
    assert.ok(detail, "detail card");
    assert.equal(detail.getAttribute("data-request-state"), "OPEN");
    assert.match(detail.textContent ?? "", /Information required/);
    assert.match(
      detail.textContent ?? "",
      /Related obligation · Account data storage/,
    );
    assert.match(detail.textContent ?? "", /Why we ask/);
    assert.match(detail.textContent ?? "", /Your answer/);
    assert.match(
      detail.textContent ?? "",
      new RegExp(
        String((open as Record<string, unknown>).question).slice(0, 20),
      ),
    );
  });

  it("shows an answered request read-only and offers the answer form only for an open one", () => {
    let findingsOpened = 0;
    let progressOpened = 0;
    const root = render(
      <InformationRequestsPanel
        assessmentId={assessmentId}
        requests={[answered, open] as never}
        ruleNames={names}
        ruleReferences={references}
        answerState={idle}
        onAnswer={() => {}}
        onViewFindings={() => {
          findingsOpened += 1;
        }}
        onViewProgress={() => {
          progressOpened += 1;
        }}
      />,
    );
    assert.ok(
      root.querySelector(
        '[data-slot="information-request-detail"] [role="group"]',
      ),
      "an open request has the answer group",
    );
    const row = [
      ...root.querySelectorAll(
        '[data-slot="information-requests-list"] button',
      ),
    ].find((button) => (button.textContent ?? "").includes("User consent"));
    assert.ok(row, "answered request row");
    click(row);
    const detail = root.querySelector(
      '[data-slot="information-request-detail"]',
    )!;
    assert.equal(detail.getAttribute("data-request-state"), "CLOSED");
    assert.equal(
      detail.querySelector('[role="group"]'),
      null,
      "no form for an answered request",
    );
    // An answered request says what happened to the answer and leads on to the findings / the run progress.
    assert.match(
      detail.textContent ?? "",
      /Your answer is recorded and linked to User consent/,
    );
    const action = (label: RegExp) =>
      [...detail.querySelectorAll("button")].find((button) =>
        label.test(button.textContent ?? ""),
      );
    click(action(/Review findings/)!);
    click(action(/View audit progress/)!);
    assert.equal(findingsOpened, 1);
    assert.equal(progressOpened, 1);
  });

  it("states that there are no requests instead of an empty card", () => {
    const root = render(
      <InformationRequestsPanel
        assessmentId={assessmentId}
        requests={[]}
        ruleNames={names}
        ruleReferences={references}
        answerState={idle}
        onAnswer={() => {}}
      />,
    );
    assert.equal(
      root.querySelector('[data-slot="information-request-detail"]'),
      null,
    );
    assert.match(root.textContent ?? "", /No follow-up requests/);
  });
});

// A saved proposal can leave the question open after a successful POST.
it("explains that a saved answer still needs clarification", () => {
  const root = render(
    <InformationRequestsPanel
      assessmentId={assessmentId}
      requests={
        [
          {
            ...open,
            answers: [
              {
                proposalStatus: HUMAN_FACT_PROPOSAL_STATUSES.pendingReview,
                guardFailure:
                  HUMAN_FACT_GUARD_FAILURES.UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW,
              },
            ],
          },
        ] as never
      }
      ruleNames={names}
      ruleReferences={references}
      answerState={idle}
      onAnswer={() => {}}
    />,
  );
  assert.match(
    root.querySelector('[role="status"]')?.textContent ?? "",
    /Your answer was saved.*I don.t know/,
  );
});
