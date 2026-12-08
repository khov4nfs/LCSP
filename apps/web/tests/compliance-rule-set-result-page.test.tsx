import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  buttons,
  byText,
  click,
  installFetch,
  render,
  settle,
} from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_RULE_SET_ERROR_CODES,
  complianceRuleSetResultSchema,
} from "@lcsp/contracts/compliance-rule-set";
import { problemEnvelope } from "../src/lib/api/problem-envelope.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceRuleSetResultPage } from "../src/features/admin/components/organisms/compliance-rule-set-result-page.tsx";

setAppLocale("en");

const result = complianceRuleSetResultSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/admin-compliance-rule-set-result.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
);
const ID = result.ruleSet.ruleSetVersionId;
const ROUTE = `GET /api/admin/compliance-rule-sets/${ID}`;

function client() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
}

function open() {
  return render(
    <QueryClientProvider client={client()}>
      <ComplianceRuleSetResultPage ruleSetVersionId={ID} />
    </QueryClientProvider>,
  );
}

test("the result page uses the display number once and keeps technical data collapsed", async () => {
  const stub = installFetch({
    [ROUTE]: {
      ...result,
      versionNumber: 3,
      legalSourceVersion: {
        ...result.legalSourceVersion,
        version: "legal-library.v5",
      },
    },
  });
  try {
    const rendered = open();
    await settle();
    const text = rendered.textContent ?? "";
    assert.equal(rendered.querySelector("h1")?.textContent, "Version 3");
    assert.equal(text.split("Version 3").length, 2);
    assert.match(text, /Active/);
    assert.match(text, /Version 5/);
    for (const document of result.legalSourceVersion.documents) {
      assert.ok(text.includes(document.title), document.title);
    }
    const technical = [...rendered.querySelectorAll("details")].find((detail) =>
      detail
        .querySelector("summary")
        ?.textContent?.includes("Technical details"),
    );
    assert.equal(technical?.open, false);
    assert.ok(technical?.textContent?.includes(result.ruleSet.ruleSetDigest));
    assert.ok(
      [...rendered.querySelectorAll("a")].some(
        (link) => link.getAttribute("href") === "/admin/compliance-rule-sets",
      ),
      "links back to the rule sets",
    );
    assert.equal(
      stub.calls.filter((call) => call.method === "POST").length,
      0,
      "read-only",
    );
  } finally {
    stub.restore();
  }
});

test("assessment rules show linked limits without a separate legal requirement list", async () => {
  const stub = installFetch({ [ROUTE]: result });
  try {
    const rendered = open();
    await settle();
    const text = rendered.textContent ?? "";
    const requirement = result.ruleSet.legalRequirements[0];
    assert.ok(!text.includes(requirement.title));
    assert.ok(!text.includes(requirement.proposition));
    assert.equal(
      byText(rendered, "button", "Compare source excerpts & prepared rules"),
      null,
    );
    // The rule disclosure shows the linked limits and original investigation goals only.
    const rule = result.ruleSet.assessmentRules[0];
    const ruleRow = [...rendered.querySelectorAll("details")].find(
      (row) =>
        row.querySelector("summary")?.textContent?.trim() === rule.concept,
    );
    assert.ok(ruleRow);
    assert.deepEqual(
      [...ruleRow.querySelectorAll("dt")].map((label) => label.textContent),
      ["Limits", "Investigation goals"],
    );
    assert.deepEqual(
      [...ruleRow.querySelectorAll("li")].map((item) => item.textContent),
      [...requirement.qualifiers, ...rule.investigationGoals],
    );
  } finally {
    stub.restore();
  }
});

test("a rule without linked limits shows the empty label and retains its investigation goals", async () => {
  const bare = structuredClone(result);
  bare.ruleSet.legalRequirements[0].qualifiers = [];
  const stub = installFetch({ [ROUTE]: bare });
  try {
    const rendered = open();
    await settle();
    const ruleRow = rendered.querySelector("details");
    assert.match(ruleRow?.textContent ?? "", /None stated/);
    assert.ok(
      ruleRow?.textContent?.includes(
        bare.ruleSet.assessmentRules[0].investigationGoals[0],
      ),
    );
  } finally {
    stub.restore();
  }
});

test("the result page switches rule groups and shows only their linked limits", async () => {
  // A standalone requirement cannot create an empty rule tab or leak its limits into a rule.
  const grouped = structuredClone(result);
  const [rule] = grouped.ruleSet.assessmentRules;
  const [requirement] = grouped.ruleSet.legalRequirements;
  grouped.ruleSet.assessmentRules = [
    { ...rule, mainGroup: RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE },
    {
      ...rule,
      assessmentRuleId: "OVERSIGHT-RULE",
      mainGroup: RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
      concept: "Oversight rule",
      legalRequirementIds: ["OVERSIGHT-REQUIREMENT"],
    },
  ];
  grouped.ruleSet.legalRequirements.push(
    {
      ...requirement,
      legalRequirementId: "OVERSIGHT-REQUIREMENT",
      title: "Oversight requirement",
      qualifiers: ["Oversight limit"],
    },
    {
      ...requirement,
      legalRequirementId: "UNLINKED-REQUIREMENT",
      title: "Unlinked requirement",
      qualifiers: ["Unlinked limit"],
    },
  );
  const stub = installFetch({ [ROUTE]: grouped });
  try {
    const rendered = open();
    await settle();
    // The top tabs switch review modes; the nested tabs select individual groups.
    const reviewTabs = [
      ...rendered.querySelectorAll(
        '[role="tablist"][aria-label="Rule set result"] [role="tab"]',
      ),
    ];
    assert.deepEqual(
      reviewTabs.map((tab) => tab.textContent),
      ["Rules by group", "Changes from the previous version"],
    );
    assert.equal(reviewTabs[0]?.getAttribute("aria-selected"), "true");
    const tabs = [
      ...rendered.querySelectorAll(
        '[role="tablist"][aria-orientation="vertical"] [role="tab"]',
      ),
    ];
    assert.equal(tabs.length, 2);
    assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");
    assert.ok(rendered.textContent?.includes(requirement.qualifiers[0]));
    assert.doesNotMatch(
      rendered.textContent ?? "",
      /Oversight rule|Oversight limit|Unlinked limit/,
    );

    click(tabs[1]);
    assert.match(rendered.textContent ?? "", /Oversight rule/);
    assert.match(rendered.textContent ?? "", /Oversight limit/);
    assert.ok(!rendered.textContent?.includes(requirement.qualifiers[0]));
    assert.doesNotMatch(
      rendered.textContent ?? "",
      /Oversight requirement|Unlinked requirement|Unlinked limit/,
    );
    assert.equal(
      stub.calls.filter((call) => `${call.method} ${call.url}` === ROUTE)
        .length,
      1,
    );
  } finally {
    stub.restore();
  }
});

test("a superseded version stays readable and shows when it was superseded", async () => {
  const superseded = structuredClone(result);
  superseded.ruleSet.lifecycleState = "SUPERSEDED";
  superseded.supersededAt = "2026-10-14T01:00:00.000Z";
  const stub = installFetch({ [ROUTE]: superseded });
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /Superseded/);
  } finally {
    stub.restore();
  }
});

test("the comparison section is offered for ACTIVE and SUPERSEDED versions only", async () => {
  for (const [lifecycleState, offered] of [
    ["ACTIVE", true],
    ["SUPERSEDED", true],
    ["BUILDING", false],
    ["INVALID", false],
  ] as const) {
    const viewed = structuredClone(result);
    viewed.ruleSet.lifecycleState = lifecycleState;
    const stub = installFetch({ [ROUTE]: viewed });
    try {
      const rendered = open();
      await settle();
      assert.equal(
        [...rendered.querySelectorAll('[role="tab"]')].some(
          (tab) => tab.textContent === "Changes from the previous version",
        ),
        offered,
        lifecycleState,
      );
    } finally {
      stub.restore();
    }
  }
});

test("an unknown version shows a not-found state without a retry loop", async () => {
  const stub = installFetch({
    [ROUTE]: Response.json(
      problemEnvelope(COMPLIANCE_RULE_SET_ERROR_CODES.ruleSetNotFound, 404),
      {
        status: 404,
      },
    ),
  });
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /not found/i);
    assert.equal(byText(rendered, "button", "Retry"), null);
  } finally {
    stub.restore();
  }
});

test("a failed load shows an error with a working retry", async () => {
  const routes: Record<string, unknown> = {
    [ROUTE]: Response.json(problemEnvelope("UPSTREAM_UNAVAILABLE", 503), {
      status: 503,
    }),
  };
  const stub = installFetch(routes);
  try {
    const rendered = open();
    await settle();
    assert.match(rendered.textContent ?? "", /Could not load rule set result/);
    routes[ROUTE] = result;
    click(
      buttons(rendered).find((button) =>
        /Retry/.test(button.textContent ?? ""),
      ) ?? null,
    );
    await settle(8);
    assert.match(rendered.textContent ?? "", /Legal Source provenance/);
  } finally {
    stub.restore();
  }
});
