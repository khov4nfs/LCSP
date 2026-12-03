// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { render } from "./support/dom.ts";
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

test("rules are shown under their groups in taxonomy order with counts and an ungrouped section last", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={rules} locale="en" />,
  );
  const sections = [...rendered.querySelectorAll("[data-rule-group]")];
  assert.deepEqual(
    sections.map((section) => section.getAttribute("data-rule-group")),
    ["CONSENT_AND_NOTICE", "HUMAN_OVERSIGHT_INTERVENTION", "UNGROUPED"],
  );
  const text = rendered.textContent ?? "";
  assert.ok(
    text.includes(RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn),
  );
  assert.ok(text.includes("Rules: 2"));
  assert.ok(text.includes("Ungrouped"));
  for (const concept of [
    "Oversight rule",
    "Consent rule one",
    "Consent rule two",
    "Legacy rule",
  ])
    assert.ok(text.includes(concept), concept);
});

test("summary chips link to the matching group sections", () => {
  const rendered = render(
    <ComplianceRuleSetGroupsView rules={rules} locale="en" />,
  );
  const hrefs = [...rendered.querySelectorAll("nav a")].map((link) =>
    link.getAttribute("href"),
  );
  assert.deepEqual(hrefs, [
    "#rule-group-CONSENT_AND_NOTICE",
    "#rule-group-HUMAN_OVERSIGHT_INTERVENTION",
    "#rule-group-UNGROUPED",
  ]);
  for (const href of hrefs)
    assert.ok(rendered.querySelector(href as string), `${href} target exists`);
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
