import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, settle, click, byText, installFetch } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { RuleAuditPicker } from "../src/features/assessment-runtime/components/organisms/rule-audit-picker.tsx";
import { resolveAppMessage } from "../src/lib/i18n.ts";

/**
 * LCSP-426 P6.A: the production selection step (`RuleAuditPicker`) in Figma frames 76 / 95 and the
 * filter overlays 1737:13992 / 1737:14015 / 1737:14036. Behavior only: roles, text, aria, state.
 */
const catalog = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/lcsp-426-rule-selection.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const request = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-request.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const id = catalog.assessmentId as string;

function mount(extra: Record<string, unknown> = {}) {
  const fetchStub = installFetch({
    [`GET /api/assessments/${id}/rules`]: catalog,
    ...extra,
  });
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RuleAuditPicker assessmentId={id} />
    </QueryClientProvider>,
  );
  return {
    view,
    fetchStub,
    done: () => {
      fetchStub.restore();
      client.clear();
      act(() => setAppLocale("en"));
    },
  };
}

const rows = (view: HTMLElement) =>
  [...view.querySelectorAll<HTMLElement>("tr[data-rule-id]")];
const rowIds = (view: HTMLElement) =>
  rows(view).map((row) => row.dataset.ruleId);
const button = (view: HTMLElement, name: string) =>
  byText<HTMLButtonElement>(view, "button", name);

test("Figma 76/95: the selection step is a titled page with a count banner and a legal requirements table", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    const heading = [...view.querySelectorAll("h2")].find(
      (node) => node.textContent === "Select rules to evaluate",
    );
    assert.ok(heading, "page heading from the Figma frame");
    assert.match(
      view.textContent ?? "",
      /Choose legal requirements to assess independently/,
    );
    assert.match(view.textContent ?? "", /0 of 8 selected/);
    assert.match(
      view.textContent ?? "",
      /Select requirements to start a new evaluation\./,
    );
    const headers = [...view.querySelectorAll("th")].map((th) =>
      th.textContent?.trim(),
    );
    assert.deepEqual(headers, [
      "Select · Legal obligation",
      "Legal reference",
      "Previous result",
    ]);
    assert.equal(rows(view).length, 8);
    assert.match(
      view.textContent ?? "",
      /8 rules in scope · 4 with a result · 4 without a result yet/,
    );
    // Nothing is preselected and the empty selection cannot start or clear anything.
    assert.equal(button(view, "Run selected rules")?.disabled, true);
    assert.equal(button(view, "Clear selection")?.disabled, true);
    assert.ok(
      view.querySelector('[role="checkbox"][aria-checked="true"]') === null,
    );
  } finally {
    done();
  }
});

test("Figma 76: ticking rows updates the banner, enables Run/Clear, and ready rows stay locked", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    const tick = (ruleId: string) =>
      act(() =>
        view
          .querySelector<HTMLElement>(
            `[data-rule-id="${ruleId}"] [role="checkbox"]`,
          )!
          .click(),
      );
    tick("Rule-1");
    tick("Rule-5");
    await settle();
    assert.match(view.textContent ?? "", /2 of 8 selected/);
    assert.ok(
      !/Select requirements to start a new evaluation\./.test(
        view.textContent ?? "",
      ),
    );
    assert.equal(button(view, "Run selected rules")?.disabled, false);
    assert.equal(button(view, "Clear selection")?.disabled, false);
    assert.equal(
      view.querySelector('[data-rule-id="Rule-1"]')?.getAttribute("data-selected"),
      "true",
    );
    // A rule that already has a result cannot be re-selected from this step.
    const ready = view.querySelector<HTMLElement>(
      '[data-rule-id="Rule-2"] [role="checkbox"]',
    );
    assert.ok(ready?.hasAttribute("data-disabled") || ready?.getAttribute("aria-disabled") === "true");
    assert.ok(byText(view.querySelector('[data-rule-id="Rule-2"]')!, "button", "View result"));

    click(button(view, "Clear selection"));
    await settle();
    assert.match(view.textContent ?? "", /0 of 8 selected/);
    assert.equal(button(view, "Run selected rules")?.disabled, true);
  } finally {
    done();
  }
});

test("Figma 76: Run selected rules starts exactly the ticked rules once", async () => {
  setAppLocale("en");
  const { view, fetchStub, done } = mount({
    [`POST /api/assessments/${id}/rule-audits`]: request,
  });
  try {
    await settle();
    for (const ruleId of ["Rule-1", "Rule-5"])
      act(() =>
        view
          .querySelector<HTMLElement>(
            `[data-rule-id="${ruleId}"] [role="checkbox"]`,
          )!
          .click(),
      );
    await settle();
    click(button(view, "Run selected rules"));
    await settle();
    const sent = fetchStub.calls.filter((call) => call.method === "POST");
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(sent[0]!.body ?? "{}").rules, [
      { assessmentRuleId: "Rule-1", assessmentRuleVersion: "v1" },
      { assessmentRuleId: "Rule-5", assessmentRuleVersion: "v1" },
    ]);
  } finally {
    done();
  }
});

test("Figma filter overlays: search narrows rows, keeps the selection, and an empty result explains itself", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    act(() =>
      view
        .querySelector<HTMLElement>('[data-rule-id="Rule-1"] [role="checkbox"]')!
        .click(),
    );
    await settle();
    const search = view.querySelector<HTMLInputElement>(
      'input[aria-label="Search assessment rules"]',
    );
    assert.ok(search, "search input is labelled");
    assert.equal(search.placeholder, "Search rules…");
    const type = (value: string) =>
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!;
        setter.call(search, value);
        search.dispatchEvent(new Event("input", { bubbles: true }));
      });
    type("removal");
    await settle();
    assert.deepEqual(rowIds(view), ["Rule-5"]);
    // The hidden Rule-1 stays selected while it is filtered out.
    assert.match(view.textContent ?? "", /1 of 8 selected/);
    type("zzz-no-match");
    await settle();
    assert.equal(rows(view).length, 0);
    assert.match(view.textContent ?? "", /No matching records/);
    type("");
    await settle();
    assert.equal(rows(view).length, 8);
    assert.equal(
      view.querySelector('[data-rule-id="Rule-1"]')?.getAttribute("data-selected"),
      "true",
    );
  } finally {
    done();
  }
});

test("Figma 76: Select all matching selects only eligible matching rules and toggles them off again", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    const toggle = () =>
      view.querySelector<HTMLElement>(
        '[role="checkbox"][aria-label="Select all matching"]',
      );
    assert.ok(toggle(), "Select all matching is a labelled checkbox");
    act(() => toggle()!.click());
    await settle();
    // Rule-1, Rule-5, Rule-7 and Rule-8 are selectable; the four ready rules stay locked.
    assert.match(view.textContent ?? "", /4 of 8 selected/);
    assert.equal(toggle()?.getAttribute("aria-checked"), "true");
    act(() => toggle()!.click());
    await settle();
    assert.match(view.textContent ?? "", /0 of 8 selected/);
  } finally {
    done();
  }
});

test("Figma overlays 1737:14015 / 1737:14036: source and outcome filters list only values present in the catalog", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    const source = view.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Filter by legal source"]',
    );
    const outcome = view.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Filter by result"]',
    );
    assert.ok(source && outcome, "both filters are labelled comboboxes");
    assert.match(source.textContent ?? "", /All legal sources/);
    assert.match(outcome.textContent ?? "", /All outcomes/);
  } finally {
    done();
  }
});

test("vi: the same screen resolves its copy from the Vietnamese catalog", async () => {
  setAppLocale("vi");
  const { view, done } = mount();
  try {
    await settle();
    const text = view.textContent ?? "";
    assert.ok(
      text.includes(resolveAppMessage("pages.assessmentWorkspace.selectedAudit.title")),
    );
    assert.ok(
      text.includes(
        resolveAppMessage("pages.assessmentWorkspace.selectedAudit.noneSelected"),
      ),
    );
    assert.ok(!/Select rules to evaluate/.test(text));
    assert.equal(rows(view).length, 8);
  } finally {
    done();
  }
});

test("Figma overlay 1737:14015: choosing a legal source lists only its rules and keeps the selection", async () => {
  setAppLocale("en");
  const { view, done } = mount();
  try {
    await settle();
    act(() =>
      view
        .querySelector<HTMLElement>('[data-rule-id="Rule-1"] [role="checkbox"]')!
        .click(),
    );
    const source = view.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Filter by legal source"]',
    )!;
    act(() => {
      source.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      source.click();
    });
    await settle();
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((node) => node.textContent?.includes("Personal data protection"));
    assert.ok(option, "source options come from the catalog");
    act(() => option.click());
    await settle();
    assert.deepEqual(rowIds(view), ["Rule-3"]);
    assert.match(view.textContent ?? "", /1 of 8 selected/);
  } finally {
    done();
  }
});
