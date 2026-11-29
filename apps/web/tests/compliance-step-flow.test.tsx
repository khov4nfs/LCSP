import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { RULE_DECISION_COMPLIANCE_OUTCOMES } from "@lcsp/contracts/assessment";
import { render, click } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { ComplianceStepFlow } from "../src/features/assessment-runtime/components/molecules/compliance-step-flow.tsx";

/**
 * LCSP-426 P6 review: at narrow widths no step may be clipped behind a horizontal scroller.
 * Behavior only: every step is reachable by accessible text and the container wraps instead of scrolling.
 */
test("every step is a named button and the flow wraps instead of scrolling or clipping", () => {
  act(() => setAppLocale("en"));
  const selected: string[] = [];
  const view = render(
    <ComplianceStepFlow
      outcome={RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT}
      onSelectStep={(step) => selected.push(step)}
    />,
  );
  const nav = view.querySelector("nav");
  assert.ok(nav, "navigation landmark");
  assert.ok(nav.getAttribute("aria-label"), "landmark is named");
  const buttons = [...nav.querySelectorAll("button")];
  assert.equal(buttons.length, 6);
  for (const label of ["Legal Rule", "Applicability"]) {
    assert.ok(
      buttons.some((button) => button.textContent?.trim() === label),
      `step ${label} is readable`,
    );
  }
  assert.ok(buttons.every((button) => (button.textContent ?? "").trim().length > 0));
  const classes = nav.className.split(/\s+/);
  assert.ok(classes.includes("flex-wrap"), "steps wrap at narrow widths");
  assert.ok(!classes.some((name) => name.startsWith("overflow-x-")), "no horizontal scroller can clip a step");
  for (const wrapper of nav.querySelectorAll(":scope > div")) {
    assert.ok(!wrapper.className.split(/\s+/).includes("shrink-0"), "no step is forced wider than its row");
  }
  click(buttons[1]);
  assert.deepEqual(selected, ["applicability"]);
});
