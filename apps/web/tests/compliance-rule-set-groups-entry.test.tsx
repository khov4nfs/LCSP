// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { render } from "./support/dom.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import { TooltipProvider } from "../src/components/ui/tooltip.tsx";
import { setAppLocale } from "../src/lib/locale.ts";
import type { ComplianceRuleSetRow } from "../src/features/admin/types/compliance-rule-sets.types.ts";
import { ComplianceRuleSetActiveCard } from "../src/features/admin/components/molecules/compliance-rule-set-active-card.tsx";

setAppLocale("en");

const ID = "00000000-0000-4000-8000-000000000001";
const active: ComplianceRuleSetRow = {
  ruleSetVersionId: ID,
  version: "legal-library.v5.p1",
  versionNumber: 3,
  legalSourceVersionId: "00000000-0000-4000-8000-000000000002",
  ruleSetDigest: "a".repeat(64),
  lifecycleState: ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  activatedAt: "2026-12-01T00:00:00.000Z",
  legalSourceVersion: "legal-library.v5",
  createdAt: "2026-12-01T00:00:00.000Z",
  supersededAt: null,
  legalRequirementCount: 3,
  assessmentRuleCount: 5,
};

test("the active rule set card links only to the result page; grouped view is reached from the result page", () => {
  const rendered = render(
    <TooltipProvider>
      <ComplianceRuleSetActiveCard ruleSet={active} />
    </TooltipProvider>,
  );
  const hrefs = [...rendered.querySelectorAll("a")].map((link) =>
    link.getAttribute("href"),
  );
  assert.ok(hrefs.includes(`/admin/compliance-rule-sets/${ID}`));
  assert.ok(!hrefs.includes(`/admin/compliance-rule-sets/${ID}/groups`));
  assert.doesNotMatch(rendered.textContent ?? "", /View by group/);
  // The active version appears once, its source uses a friendly label, and hashes stay out of the overview.
  const text = rendered.textContent ?? "";
  assert.equal(text.split("Version 3").length, 2);
  assert.match(text, /Version 5/);
  assert.doesNotMatch(text, /legal-library|[a-f0-9]{64}/);
});

test("without an active rule set the card offers no grouped view", () => {
  const rendered = render(
    <TooltipProvider>
      <ComplianceRuleSetActiveCard ruleSet={undefined} />
    </TooltipProvider>,
  );
  assert.equal(rendered.querySelectorAll("a").length, 0);
});
