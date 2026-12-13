import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
// The DOM globals must exist before the UI primitives (base-ui) are loaded, so this import stays first.
import {
  buttons,
  byText,
  click,
  installFetch,
  render,
  settle,
} from "./support/dom.ts";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";

const pushed: string[] = [];
mock.module("next/navigation", {
  namedExports: {
    useRouter: () => ({
      push: (path: string) => pushed.push(path),
      replace: () => undefined,
    }),
  },
});

const { setAppLocale } = await import("../src/lib/locale.ts");
const { LocaleProvider } = await import(
  "../src/components/providers/locale-provider.tsx"
);
const { ReassessmentWorkspace } = await import(
  "../src/features/assessment-reassessment/components/organisms/reassessment-workspace.tsx"
);
setAppLocale("en");

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const BASE = uuid(1);
const TARGET = uuid(2);
const RS_BASE = uuid(3);
const RS_NOW = uuid(4);
const RS_OLD = uuid(5);
const PLAN_ID = uuid(6);
const PLAN_DIGEST = `sha256:${"d".repeat(64)}`;
const OLD_SHA = "a".repeat(40);
const NEW_SHA = "b".repeat(40);
const OPTIONS_URL = `/api/assessments/${BASE}/reassessment-options`;
const PREVIEW_URL = `/api/assessments/${BASE}/reassessments/preview`;
const CONFIRM_URL = `/api/assessments/${BASE}/reassessments`;

const options: ReassessmentOptions = {
  assessmentName: "Checkout audit",
  repositories: [
    {
      baseRepositorySnapshotId: "snap-1",
      repositoryKey: "backend",
      repositoryFullName: "acme/backend",
      sourcePathPrefix: null,
      commit: OLD_SHA,
      branch: "main",
    },
  ],
  baseRuleSet: { id: RS_BASE, version: "v4" },
  currentRuleSet: { id: RS_NOW, version: "v5" },
  historicalRuleSets: [
    { id: RS_OLD, version: "v3", activatedAt: null, supersededAt: "2026-06-01T00:00:00.000Z" },
  ],
  rules: [
    { assessmentRuleId: "R1", assessmentRuleVersion: "1", concept: "Retention" },
    { assessmentRuleId: "R2", assessmentRuleVersion: "2", concept: "Consent" },
    { assessmentRuleId: "R9", assessmentRuleVersion: "1", concept: "Legacy duty" },
  ],
  previousSelectedRuleIds: ["R1", "R2"],
};

function planResponse(plan: Record<string, unknown> = {}) {
  return {
    planId: PLAN_ID,
    planDigest: PLAN_DIGEST,
    expiresAt: "2026-12-13T10:30:00.000Z",
    selectedRuleCount: 2,
    estimatedRulesToExecute: 2,
    plan: {
      baseAssessmentId: BASE,
      triggerType: "MANUAL_CODE_REASSESSMENT",
      executionMode: "FULL",
      purpose: "CODE_REASSESSMENT",
      businessContextMode: "COLLECT_AGAIN",
      repositories: [
        {
          baseRepositorySnapshotId: "snap-1",
          repositoryKey: "backend",
          repositoryId: "42",
          repositoryFullName: "acme/backend",
          sourcePathPrefix: null,
          selectorType: "BRANCH",
          requestedRevision: "develop",
          previousCommit: OLD_SHA,
          targetCommit: NEW_SHA,
          changed: true,
        },
      ],
      ruleSetVersionId: RS_BASE,
      ruleSetDigest: "digest",
      legalSourceVersionId: "ls-1",
      historicalLegalBasis: false,
      legalEvaluationDate: "2026-12-13",
      scopeMode: "SELECTED_RULES",
      selectedRules: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "1" },
        { assessmentRuleId: "R2", assessmentRuleVersion: "2" },
      ],
      unmappedRules: [],
      versionChangedRuleCount: 0,
      contextCandidates: [],
      ...plan,
    },
  };
}

const outcome = (status = "AUDIT_SUBMITTED", failureCode: string | null = null) => ({
  reassessmentId: uuid(7),
  targetAssessmentId: TARGET,
  status,
  failureCode,
});

const problem = (code: string, status: number) =>
  Response.json({ ok: false, problem: { code, status } }, { status });

const clients: QueryClient[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
  pushed.length = 0;
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return render(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(LocaleProvider, {
        initialLocale: "en",
        children: React.createElement(ReassessmentWorkspace, {
          assessmentId: BASE,
        }),
      }),
    ),
  );
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
/** The radio control inside the choice card whose label starts with the given text. */
function radio(container: ParentNode, label: string) {
  const card = byText<HTMLElement>(container, "label", new RegExp(`^${escape(label)}`, "u"));
  assert(card, `radio choice "${label}" was not found`);
  const control = card.querySelector<HTMLElement>('[role="radio"]');
  assert(control, `radio control of "${label}" was not found`);
  return control;
}
function checkbox(container: ParentNode, label: RegExp) {
  const row = byText<HTMLElement>(container, "label", label);
  assert(row, `checkbox "${label}" was not found`);
  return row.querySelector<HTMLElement>('[role="checkbox"]');
}
function button(container: ParentNode, label: string) {
  return byText<HTMLButtonElement>(container, "button", label);
}
function typeInto(input: HTMLInputElement | null, value: string) {
  assert(input, "input to type into was not found");
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
const posted = (calls: { url: string; method: string; body: string | null }[], url: string) =>
  calls.filter((call) => call.method === "POST" && call.url === url);
function body(calls: { url: string; method: string; body: string | null }[], url: string) {
  const [call] = posted(calls, url);
  assert(call?.body, `no POST to ${url}`);
  return JSON.parse(call.body);
}
async function previewDefault(container: HTMLElement) {
  click(button(container, "Preview reassessment"));
  await settle();
}

test("starts from the safest choices and previews exactly what was assessed before", async () => {
  const { calls, restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
  });
  try {
    const container = mount();
    await settle();
    assert(container.textContent?.includes("Original assessment"));
    assert(container.textContent?.includes("acme/backend"));
    assert(container.textContent?.includes("Commit aaaaaaa"));
    assert.equal(radio(container, "Keep the previous commit").getAttribute("aria-checked"), "true");
    assert.equal(radio(container, "Keep the previous legal version").getAttribute("aria-checked"), "true");
    assert.equal(radio(container, "Rules assessed before").getAttribute("aria-checked"), "true");
    assert.equal(radio(container, "Collect again").getAttribute("aria-checked"), "true");
    // The run type is information, never a choice.
    assert(container.textContent?.includes("Full assessment"));

    await previewDefault(container);

    const request = body(calls, PREVIEW_URL);
    assert.deepEqual(request.repositories, [
      { baseRepositorySnapshotId: "snap-1", selector: { type: "SAME_COMMIT" } },
    ]);
    assert.deepEqual(request.legalVersion, { type: "SAME_RULE_SET" });
    assert.deepEqual(request.scope, { type: "PREVIOUS_SELECTED_RULES", rules: [] });
    assert.equal(request.businessContextMode, "COLLECT_AGAIN");
    assert.equal(request.executionMode, "FULL");
    assert(container.textContent?.includes("Review before you start"));
  } finally {
    restore();
  }
});

test("a branch choice starts from the original branch, needs text, and sends the typed branch", async () => {
  const { calls, restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
  });
  try {
    const container = mount();
    await settle();
    click(radio(container, "Latest commit of a branch"));
    await settle();
    const input = container.querySelector<HTMLInputElement>("#reassessment-repository-0-value");
    assert.equal(input?.value, "main");

    typeInto(input, "");
    await previewDefault(container);
    assert(container.textContent?.includes("Enter a branch name, commit or tag."));
    assert.equal(posted(calls, PREVIEW_URL).length, 0);

    typeInto(input, " develop ");
    await previewDefault(container);
    assert.deepEqual(body(calls, PREVIEW_URL).repositories[0].selector, {
      type: "BRANCH",
      branch: "develop",
    });
  } finally {
    restore();
  }
});

test("a specific commit must be a full commit id", async () => {
  const { calls, restore } = installFetch({ [`GET ${OPTIONS_URL}`]: options });
  try {
    const container = mount();
    await settle();
    click(radio(container, "A specific commit"));
    await settle();
    typeInto(container.querySelector("#reassessment-repository-0-value"), "a12bc34");
    await previewDefault(container);
    assert(container.textContent?.includes("Enter the full commit id (40 characters or more)."));
    assert.equal(posted(calls, PREVIEW_URL).length, 0);
  } finally {
    restore();
  }
});

test("reviews the plan in plain words and confirms with the plan identity and a key, then opens the new assessment", async () => {
  const { calls, restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
    [`POST ${CONFIRM_URL}`]: outcome(),
  });
  try {
    const container = mount();
    await settle();
    await previewDefault(container);
    const text = container.textContent ?? "";
    assert(text.includes("Changed"));
    assert(text.includes("aaaaaaa") && text.includes("bbbbbbb"));
    assert(text.includes("Legal version v4"));
    assert(text.includes("2 rules will be assessed"));
    assert(text.includes("Assessed as of"));
    // No technical identifiers are shown to the customer.
    assert(!text.includes(PLAN_ID) && !text.includes(PLAN_DIGEST) && !text.includes(NEW_SHA));
    assert(!text.includes("Earlier legal version"));

    click(button(container, "Start reassessment"));
    await settle();

    const confirm = body(calls, CONFIRM_URL);
    assert.equal(confirm.planId, PLAN_ID);
    assert.equal(confirm.planDigest, PLAN_DIGEST);
    assert.match(confirm.idempotencyKey, /^[0-9a-f-]{36}$/u);
    assert.deepEqual(confirm.acknowledgedUnmappedRuleIds, []);
    assert.deepEqual(pushed, [`/assessments/${TARGET}`]);
  } finally {
    restore();
  }
});

test("warns when the legal basis is an earlier version that is not today's position", async () => {
  const { restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse({
      historicalLegalBasis: true,
      ruleSetVersionId: RS_OLD,
    }),
  });
  try {
    const container = mount();
    await settle();
    await previewDefault(container);
    const text = container.textContent ?? "";
    assert(text.includes("Earlier legal version"));
    assert(text.includes("does not represent today's legal position"));
    assert(text.includes("Legal version v3"));
  } finally {
    restore();
  }
});

test("rules that will not be assessed must be acknowledged before starting, and are named", async () => {
  const { calls, restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse({
      unmappedRules: [{ assessmentRuleId: "R9", assessmentRuleVersion: "1" }],
    }),
    [`POST ${CONFIRM_URL}`]: outcome(),
  });
  try {
    const container = mount();
    await settle();
    await previewDefault(container);
    assert(container.textContent?.includes("Legacy duty (earlier version 1)"));
    assert(!container.textContent?.includes("R9"));

    click(button(container, "Start reassessment"));
    await settle();
    assert(container.textContent?.includes("Confirm that you understand which rules will not be assessed."));
    assert.equal(posted(calls, CONFIRM_URL).length, 0);

    click(checkbox(container, /I understand these rules will not be assessed/u));
    click(button(container, "Start reassessment"));
    await settle();
    assert.deepEqual(body(calls, CONFIRM_URL).acknowledgedUnmappedRuleIds, ["R9"]);
    assert.deepEqual(pushed, [`/assessments/${TARGET}`]);
  } finally {
    restore();
  }
});

test("an expired preview replaces the start button with a way to preview again", async () => {
  const { restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
    [`POST ${CONFIRM_URL}`]: problem("REASSESSMENT_PLAN_EXPIRED", 409),
  });
  try {
    const container = mount();
    await settle();
    await previewDefault(container);
    click(button(container, "Start reassessment"));
    await settle();
    assert(container.textContent?.includes("This preview has expired. Preview again to continue."));
    assert.equal(button(container, "Start reassessment"), null);
    assert(button(container, "Preview reassessment"));
    assert.deepEqual(pushed, []);
    // Technical codes never reach the customer.
    assert(!container.textContent?.includes("REASSESSMENT_PLAN_EXPIRED"));
  } finally {
    restore();
  }
});

test("explains that an unfinished assessment cannot be reassessed instead of offering a form", async () => {
  const { restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: problem("REASSESSMENT_BASE_NOT_ELIGIBLE", 409),
  });
  try {
    const container = mount();
    await settle();
    assert(container.textContent?.includes("This assessment cannot be reassessed yet"));
    assert.equal(button(container, "Preview reassessment"), null);
    assert.equal(button(container, "Try again"), null);
  } finally {
    restore();
  }
});

test("a new assessment that could not start is explained and can be opened", async () => {
  const { restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
    [`POST ${CONFIRM_URL}`]: outcome("FAILED", "ASSESSMENT_DECISION_REVISION_STALE"),
  });
  try {
    const container = mount();
    await settle();
    await previewDefault(container);
    click(button(container, "Start reassessment"));
    await settle();
    assert(container.textContent?.includes("The new assessment was created but could not start"));
    const link = byText<HTMLAnchorElement>(container, "a", "Open the new assessment");
    assert.equal(link?.getAttribute("href"), `/assessments/${TARGET}`);
    assert.deepEqual(pushed, []);
    assert(!container.textContent?.includes("ASSESSMENT_DECISION_REVISION_STALE"));
  } finally {
    restore();
  }
});

test("choosing rules again preselects the earlier rules, needs at least one, and sends exact rule identities", async () => {
  const { calls, restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: options,
    [`POST ${PREVIEW_URL}`]: planResponse(),
  });
  try {
    const container = mount();
    await settle();
    click(radio(container, "Choose rules again"));
    await settle();
    assert(container.textContent?.includes("2 of 3 rules selected"));

    click(button(container, "Clear selection"));
    await previewDefault(container);
    assert(container.textContent?.includes("Select at least one rule."));
    assert.equal(posted(calls, PREVIEW_URL).length, 0);

    click(checkbox(container, /Consent/u));
    await settle();
    assert(container.textContent?.includes("1 of 3 rules selected"));
    await previewDefault(container);
    assert.deepEqual(body(calls, PREVIEW_URL).scope, {
      type: "CUSTOM",
      rules: [{ assessmentRuleId: "R2", assessmentRuleVersion: "2" }],
    });
  } finally {
    restore();
  }
});

test("only usable legal versions are offered: no current version disables 'latest' and says why", async () => {
  const { restore } = installFetch({
    [`GET ${OPTIONS_URL}`]: { ...options, currentRuleSet: null, historicalRuleSets: [] },
  });
  try {
    const container = mount();
    await settle();
    const latest = radio(container, "Latest approved version");
    assert.equal(latest.hasAttribute("data-disabled") || latest.getAttribute("aria-disabled") === "true", true);
    assert(container.textContent?.includes("No current legal version is available right now."));
    const earlier = radio(container, "An earlier legal version");
    assert.equal(earlier.hasAttribute("data-disabled") || earlier.getAttribute("aria-disabled") === "true", true);
    assert(container.textContent?.includes("No earlier legal version is available."));
    assert(buttons(container).length > 0);
  } finally {
    restore();
  }
});

test("the page uses the standard workspace width and scrolls itself, so the legal section below the fold is reachable", async () => {
  const { restore } = installFetch({ [`GET ${OPTIONS_URL}`]: options });
  try {
    const container = mount();
    await settle();
    const frame = container.querySelector<HTMLElement>('[data-surface="assessment-workspace"]');
    assert(frame, "the page marks itself as a full-width surface so the shell does not narrow it to a reading column");
    assert(frame.classList.contains("overflow-y-auto"), "the page owns its vertical scrollbar inside the clipped shell");
    assert(frame.classList.contains("h-full"), "the page fills the clipped shell area");
    const page = frame.querySelector<HTMLElement>("div.mx-auto");
    assert(page?.classList.contains("max-w-7xl"), "the width is the standard workspace page width");
    assert(frame.textContent?.includes("Legal basis"), "the legal-version section is inside the scrollable page");
  } finally {
    restore();
  }
});
