import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  RULE_SET_DIFF_CHANGE_KINDS as K,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import type { LegalRuleActivationPreview } from "@lcsp/contracts/legal-rule-catalog";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

for (const key of [
  "window",
  "self",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom.window : dom.window[key],
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

const { resolveAppMessage } = await import("../src/lib/i18n.ts");
const { ActivationRemovalWarning } =
  await import("../src/features/admin/components/organisms/activation-removal-warning.tsx");
const { RuleSetDiffSummary } =
  await import("../src/features/admin/components/molecules/rule-set-diff-summary.tsx");
const { RuleSetDiffPanel } =
  await import("../src/features/admin/components/organisms/rule-set-diff-panel.tsx");

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function renderNode(node: ReturnType<typeof createElement>) {
  activeContainer = document.createElement("div");
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);
  act(() => {
    activeRoot!.render(node);
  });
  return activeContainer;
}

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  activeContainer?.remove();
  activeContainer = null;
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const digest = (c: string) => c.repeat(64);

function buildDiff(overrides: Partial<RuleSetDiff> = {}): RuleSetDiff {
  return {
    baseRuleSetVersionId: uuid(1),
    candidateRuleSetVersionId: uuid(2),
    added: 1,
    removed: 1,
    changed: 0,
    unchanged: 4,
    overlap: 4,
    entries: [
      { assessmentRuleId: "rule-added", concept: "Added concept", kind: K.ADDED, baseDigest: null, candidateDigest: digest("a") },
      { assessmentRuleId: "rule-removed", concept: "Removed concept", kind: K.REMOVED, baseDigest: digest("b"), candidateDigest: null },
    ],
    ...overrides,
  };
}

describe("ActivationRemovalWarning", () => {
  it("shows the removal count and reports acknowledgement changes", () => {
    const calls: boolean[] = [];
    const preview: LegalRuleActivationPreview = {
      diff: buildDiff({ removed: 3, added: 0, entries: [] }),
      activeRuleSetVersionId: uuid(1),
      removedCount: 3,
      requiresAcknowledgement: true,
    };
    const el = renderNode(
      createElement(ActivationRemovalWarning, {
        preview,
        acknowledged: false,
        onAcknowledgedChange: (value: boolean) => calls.push(value),
      }),
    );
    assert.ok(
      (el.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.removalTitle"),
      ),
    );
    const checkbox = el.querySelector<HTMLElement>(
      '[data-testid="activation-ack-removals"]',
    );
    assert.ok(checkbox);
    assert.match(el.textContent ?? "", /3/);
    assert.notEqual(checkbox.getAttribute("aria-checked"), "true");
    act(() => {
      checkbox.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(calls, [true]);
  });

  it("renders nothing when no acknowledgement is required", () => {
    const el = renderNode(
      createElement(ActivationRemovalWarning, {
        preview: {
          diff: buildDiff(),
          activeRuleSetVersionId: uuid(1),
          removedCount: 0,
          requiresAcknowledgement: false,
        },
        acknowledged: false,
        onAcknowledgedChange: () => undefined,
      }),
    );
    assert.equal(el.querySelector('[data-testid="activation-ack-removals"]'), null);
  });
});

describe("RuleSetDiffSummary", () => {
  it("puts each term before its value so assistive technology announces label then count", () => {
    const el = renderNode(
      createElement(RuleSetDiffSummary, { added: 1, removed: 2, changed: 3, unchanged: 4 }),
    );
    const groups = [...el.querySelectorAll("[data-testid='diff-summary'] > div")];
    assert.equal(groups.length, 4);
    for (const group of groups) {
      assert.deepEqual(
        [...group.children].map((child) => child.tagName),
        ["DT", "DD"],
      );
    }
    assert.deepEqual(
      groups.map((group) => group.querySelector("dd")?.textContent),
      ["1", "2", "3", "4"],
    );
  });
});

describe("RuleSetDiffPanel", () => {
  it("filters rows by change kind", () => {
    const el = renderNode(createElement(RuleSetDiffPanel, { diff: buildDiff() }));
    assert.match(el.textContent ?? "", /Added concept/);
    assert.match(el.textContent ?? "", /Removed concept/);
    const removedFilter = el.querySelector<HTMLElement>('[data-testid="diff-filter-REMOVED"]');
    assert.ok(removedFilter);
    act(() => {
      removedFilter.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    assert.doesNotMatch(el.textContent ?? "", /Added concept/);
    assert.match(el.textContent ?? "", /Removed concept/);
  });

  it("shows the zero-overlap note only when a base exists and no rule ids are shared", () => {
    const zero = renderNode(createElement(RuleSetDiffPanel, { diff: buildDiff({ overlap: 0 }) }));
    assert.ok(zero.querySelector('[data-testid="diff-zero-overlap"]'));

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const shared = renderNode(createElement(RuleSetDiffPanel, { diff: buildDiff({ overlap: 4 }) }));
    assert.equal(shared.querySelector('[data-testid="diff-zero-overlap"]'), null);

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const noBase = renderNode(
      createElement(RuleSetDiffPanel, {
        diff: buildDiff({ overlap: 0, baseRuleSetVersionId: null }),
      }),
    );
    assert.equal(noBase.querySelector('[data-testid="diff-zero-overlap"]'), null);
    assert.ok(
      (noBase.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.noBase"),
      ),
    );
  });
});
