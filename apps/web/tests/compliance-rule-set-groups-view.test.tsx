// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { click, render } from "./support/dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React from "react";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";
import { complianceRuleSetResultSchema } from "@lcsp/contracts/compliance-rule-set";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceRuleSetGroupsView } from "../src/features/admin/components/organisms/compliance-rule-set-groups-view.tsx";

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
const base = result.ruleSet.assessmentRules[0];
const rule = (
  assessmentRuleId: string,
  concept: string,
  mainGroup?: RuleCatalogGroupId,
) => ({ ...structuredClone(base), assessmentRuleId, concept, mainGroup });

const rules = [
  rule(
    "R-OVS",
    "Oversight rule",
    RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
  ),
  rule(
    "R-CON-1",
    "Consent rule one",
    RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
  ),
  rule(
    "R-CON-2",
    "Consent rule two",
    RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
  ),
  rule("R-OLD", "Legacy rule"),
];

test("the sidebar orders groups by taxonomy with counts and puts ungrouped last", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={rules} locale="en" />,
  );
  const tabs = [...rendered.querySelectorAll('[role="tab"]')];
  assert.deepEqual(
    tabs.map((tab) => tab.getAttribute("aria-label")),
    [
      `${RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn} · Rules: 2`,
      `${RULE_CATALOG_GROUP_DEFINITIONS.HUMAN_OVERSIGHT_INTERVENTION.nameEn} · Rules: 1`,
      "Ungrouped · Rules: 1",
    ],
  );
});

test("selecting a group replaces the visible rules", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={rules} locale="en" />,
  );
  // Follow the accessible tab and panel relationship used in the browser.
  const tabs = [...rendered.querySelectorAll('[role="tab"]')];
  assert.equal(
    rendered
      .querySelector('[role="tablist"]')
      ?.getAttribute("aria-orientation"),
    "vertical",
  );
  assert.equal(tabs[0]?.getAttribute("aria-selected"), "true");
  assert.match(rendered.textContent ?? "", /Consent rule one/);
  assert.match(rendered.textContent ?? "", /Consent rule two/);
  assert.doesNotMatch(rendered.textContent ?? "", /Oversight rule|Legacy rule/);

  click(tabs[1]);
  const panel = rendered.querySelector('[role="tabpanel"]');
  assert.equal(tabs[1]?.getAttribute("aria-selected"), "true");
  assert.equal(tabs[1]?.getAttribute("aria-controls"), panel?.id);
  assert.match(panel?.textContent ?? "", /Oversight rule/);
  assert.doesNotMatch(
    rendered.textContent ?? "",
    /Consent rule one|Legacy rule/,
  );

  click(tabs[2]);
  assert.match(rendered.textContent ?? "", /Legacy rule/);
  assert.doesNotMatch(rendered.textContent ?? "", /Oversight rule/);
});

test("group names follow the locale of the view", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={rules} locale="vi" />,
  );
  assert.ok(
    (rendered.textContent ?? "").includes(
      RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameVi,
    ),
  );
});

test("a rule set whose rules declare no group shows only the ungrouped section with guidance", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView
      rules={[rule("R-OLD", "Legacy rule")]}
      locale="en"
    />,
  );
  const sections = [...rendered.querySelectorAll("[data-rule-group]")];
  assert.deepEqual(
    sections.map((section) => section.getAttribute("data-rule-group")),
    ["UNGROUPED"],
  );
  assert.match(
    rendered.textContent ?? "",
    /Import the rules again with a grouped file/,
  );
});

test("a rule set with no rules says so instead of rendering blank", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={[]} locale="en" />,
  );
  assert.match(rendered.textContent ?? "", /no assessment rules/);
  assert.equal(rendered.querySelector("[data-rule-group]"), null);
});
