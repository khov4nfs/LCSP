import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";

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

const { STATUS_BADGE_TONES, StatusBadge } =
  await import("../src/components/atoms/status-badge.tsx");
const { PANEL_LOADING_LAYOUTS, PANEL_STATES, PanelState } =
  await import("../src/components/molecules/panel-state.tsx");
const { setAppLocale } = await import("../src/lib/locale.ts");

setAppLocale("en");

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

const slot = (root: ParentNode, name: string) =>
  root.querySelector(`[data-slot="${name}"]`);

describe("LCSP-426 state matrix: PanelState (Figma 1681:1307..1338)", () => {
  it("exposes the filtered state next to the five existing states", () => {
    assert.equal(PANEL_STATES.filtered, "filtered");
    assert.deepEqual(Object.keys(PANEL_STATES).sort(), [
      "empty",
      "error",
      "filtered",
      "loading",
      "populated",
      "stale",
    ]);
  });

  it("renders the error state as an alert with default copy and a working retry action", () => {
    let retried = 0;
    const el = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.error,
        onAction: () => {
          retried += 1;
        },
      }),
    );
    const alert = el.querySelector('[role="alert"]');
    assert.ok(alert, "error state must be announced as an alert");
    assert.equal(alert.getAttribute("data-state"), "error");
    assert.equal(
      slot(alert, "panel-state-title")?.textContent,
      resolveMessage("en", "common.states.error.title"),
    );
    assert.equal(
      slot(alert, "panel-state-description")?.textContent,
      resolveMessage("en", "common.states.error.description"),
    );
    const retry = alert.querySelector("button");
    assert.ok(retry);
    assert.equal(retry.textContent, resolveMessage("en", "common.states.error.action"));
    act(() => {
      retry.click();
    });
    assert.equal(retried, 1);
  });

  it("renders the filtered state as a status with a clear-filters action", () => {
    let cleared = 0;
    const el = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.filtered,
        onAction: () => {
          cleared += 1;
        },
      }),
    );
    const panel = el.querySelector('[data-state="filtered"]');
    assert.ok(panel, "filtered must be its own state, not the populated fallback");
    assert.equal(panel.getAttribute("role"), "status");
    assert.equal(
      slot(panel, "panel-state-title")?.textContent,
      resolveMessage("en", "common.states.filtered.title"),
    );
    const action = panel.querySelector("button");
    assert.ok(action);
    assert.equal(action.textContent, resolveMessage("en", "common.states.filtered.action"));
    act(() => {
      action.click();
    });
    assert.equal(cleared, 1);
  });

  it("renders the empty state with caller copy and only shows an action when one is wired", () => {
    const withoutAction = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.empty,
        title: "No assessments yet",
        description: "Create an assessment to see results here.",
      }),
    );
    const empty = withoutAction.querySelector('[data-state="empty"]');
    assert.ok(empty);
    assert.equal(empty.getAttribute("role"), "status");
    assert.equal(slot(empty, "panel-state-title")?.textContent, "No assessments yet");
    assert.equal(
      slot(empty, "panel-state-description")?.textContent,
      "Create an assessment to see results here.",
    );
    assert.equal(empty.querySelector("button"), null);

    let created = 0;
    const withAction = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.empty,
        title: "No assessments yet",
        actionLabel: "New assessment",
        onAction: () => {
          created += 1;
        },
      }),
    );
    const button = withAction.querySelector("button");
    assert.equal(button?.textContent, "New assessment");
    act(() => {
      button!.click();
    });
    assert.equal(created, 1);
  });

  it("renders loading as a busy status with the caller title, no invented description and three placeholder lines", () => {
    const el = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.loading,
        title: "Loading results",
      }),
    );
    const panel = el.querySelector('[data-state="loading"]');
    assert.ok(panel);
    assert.equal(panel.getAttribute("role"), "status");
    assert.equal(panel.getAttribute("aria-busy"), "true");
    assert.equal(panel.getAttribute("aria-label"), "Loading results");
    assert.equal(slot(panel, "panel-state-title")?.textContent, "Loading results");
    assert.equal(
      slot(panel, "panel-state-description"),
      null,
      "loading must not show a design annotation as customer copy",
    );
    assert.equal(panel.querySelectorAll('[data-slot="skeleton"]').length, 3);
    assert.equal(panel.querySelector("button"), null);
  });

  it("lets a page keep its own layout by opting into full-width loading blocks", () => {
    const el = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.loading,
        loadingLayout: PANEL_LOADING_LAYOUTS.blocks,
        title: "Legal source",
      }),
    );
    const panel = el.querySelector('[data-state="loading"]');
    assert.ok(panel);
    assert.equal(panel.getAttribute("role"), "status");
    assert.equal(panel.getAttribute("aria-busy"), "true");
    assert.equal(panel.getAttribute("aria-label"), "Legal source");
    assert.equal(panel.textContent, "", "blocks layout shows skeletons only, like the pre-card pages");
    const skeletons = [...panel.querySelectorAll('[data-slot="skeleton"]')];
    assert.equal(skeletons.length, 2);
    assert.ok(skeletons.every((node) => node.className.includes("w-full")));
  });

  it("does not claim saved results are unchanged on a generic error, and never mixes defaults into caller copy", () => {
    const generic = renderNode(createElement(PanelState, { state: PANEL_STATES.error }));
    assert.doesNotMatch(generic.textContent ?? "", /saved results|last saved/i);
    const partial = renderNode(
      createElement(PanelState, {
        state: PANEL_STATES.error,
        description: "The legal source could not be loaded.",
        actionLabel: "Try again",
        onAction: () => {},
      }),
    );
    const alert = partial.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.equal(
      slot(alert, "panel-state-description")?.textContent,
      "The legal source could not be loaded.",
    );
    assert.equal(
      slot(alert, "panel-state-title"),
      null,
      "a caller that words only the description does not get a generic default title",
    );
    assert.equal(alert.querySelector("button")?.textContent, "Try again");
  });

  it("keeps stale data visible beneath the stale notice and exposes refresh", () => {
    let refreshed = 0;
    const el = renderNode(
      createElement(
        PanelState,
        {
          state: PANEL_STATES.stale,
          title: "Last updated 10 minutes ago",
          staleNotice: "Showing the last successful result.",
          onAction: () => {
            refreshed += 1;
          },
        },
        createElement("p", null, "Existing rows"),
      ),
    );
    const stale = el.querySelector('[data-state="stale"]');
    assert.ok(stale);
    assert.equal(
      slot(stale, "panel-state-title")?.textContent,
      "Last updated 10 minutes ago",
    );
    assert.equal(
      slot(stale, "panel-state-description")?.textContent,
      "Showing the last successful result.",
    );
    assert.match(stale.textContent ?? "", /Existing rows/);
    const refresh = stale.querySelector("button");
    assert.equal(refresh?.textContent, resolveMessage("en", "common.states.stale.action"));
    act(() => {
      refresh!.click();
    });
    assert.equal(refreshed, 1);
  });

  it("renders populated content unchanged unless a summary header is requested", () => {
    const plain = renderNode(
      createElement(
        PanelState,
        { state: PANEL_STATES.populated },
        createElement("p", null, "Rows"),
      ),
    );
    const populated = plain.querySelector('[data-state="populated"]');
    assert.ok(populated);
    assert.equal(populated.textContent, "Rows");
    assert.equal(slot(populated, "panel-state-title"), null);

    let opened = 0;
    const summary = renderNode(
      createElement(
        PanelState,
        {
          state: PANEL_STATES.populated,
          title: "Results available",
          description: "8 records match the selected filters.",
          actionLabel: "View all results",
          onAction: () => {
            opened += 1;
          },
        },
        createElement("p", null, "Rows"),
      ),
    );
    const withSummary = summary.querySelector('[data-state="populated"]');
    assert.ok(withSummary);
    assert.equal(slot(withSummary, "panel-state-title")?.textContent, "Results available");
    assert.match(withSummary.textContent ?? "", /Rows/);
    const open = withSummary.querySelector("button");
    act(() => {
      open!.click();
    });
    assert.equal(opened, 1);
  });

  it("resolves every default state copy key in both locales", () => {
    const keys = [
      "common.states.empty.title",
      "common.states.empty.description",
      "common.states.filtered.title",
      "common.states.filtered.description",
      "common.states.filtered.action",
      "common.states.error.title",
      "common.states.error.description",
      "common.states.error.action",
      "common.states.stale.description",
      "common.states.stale.action",
    ] as const satisfies readonly MessageKey[];
    for (const key of keys) {
      const en = resolveMessage("en", key);
      const vi = resolveMessage("vi", key);
      assert.notEqual(en, key, `${key} missing in en`);
      assert.notEqual(vi, key, `${key} missing in vi`);
      assert.notEqual(en, vi, `${key} must be translated, not copied`);
    }
  });
});

describe("LCSP-426 status tones (Figma 1681:1295..1305)", () => {
  it("offers neutral, success, warning, danger, info and muted tones", () => {
    assert.deepEqual(Object.values(STATUS_BADGE_TONES).sort(), [
      "danger",
      "info",
      "muted",
      "neutral",
      "success",
      "warning",
    ]);
  });

  it("renders each tone with its own tone attribute and label", () => {
    for (const tone of Object.values(STATUS_BADGE_TONES)) {
      const el = renderNode(
        createElement(StatusBadge, { tone, label: `Status ${tone}` }),
      );
      const badge = el.querySelector('[data-component="StatusBadge"]');
      assert.ok(badge, `${tone} badge must render`);
      assert.equal(badge.getAttribute("data-tone"), tone);
      assert.equal(badge.textContent, `Status ${tone}`);
    }
  });

  it("styles every tone differently, including muted versus neutral", () => {
    const classByTone = new Map<string, string>();
    for (const tone of Object.values(STATUS_BADGE_TONES)) {
      const el = renderNode(createElement(StatusBadge, { tone, label: "Status" }));
      const badge = el.querySelector('[data-component="StatusBadge"]');
      classByTone.set(tone, badge?.getAttribute("class") ?? "");
    }
    assert.equal(new Set(classByTone.values()).size, classByTone.size);
  });

  it("renders the optional status dot only when requested", () => {
    const withDot = renderNode(
      createElement(StatusBadge, {
        tone: STATUS_BADGE_TONES.success,
        label: "Ready",
        showDot: true,
      }),
    );
    assert.equal(withDot.querySelectorAll('[aria-hidden="true"]').length, 1);
    const withoutDot = renderNode(
      createElement(StatusBadge, { tone: STATUS_BADGE_TONES.success, label: "Ready" }),
    );
    assert.equal(withoutDot.querySelectorAll('[aria-hidden="true"]').length, 0);
  });
});
