import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
import { enPages } from "@lcsp/i18n/locales/en";
import { viPages } from "@lcsp/i18n/locales/vi";
import { getURLFromRedirectError } from "next/dist/client/components/redirect.js";
import { isRedirectError } from "next/dist/client/components/redirect-error.js";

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

const {
  COLLECTION_METRIC_TONES,
  COLLECTION_METRIC_VARIANTS,
  CollectionMetricCard,
} = await import("../src/components/molecules/collection-metric-card.tsx");
const { LegalSourceLifecycleBadge } =
  await import("../src/features/admin/components/atoms/legal-source-lifecycle-badge.tsx");
const { default: LegalSourcesRoute } =
  await import("../src/app/(admin)/admin/legal-sources/page.tsx");
const { default: LegalSourceDetailRoute } =
  await import("../src/app/(admin)/admin/legal-sources/[sourceId]/page.tsx");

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

describe("Admin Legal Sources UI components (Frames 50-51)", () => {
  it("renders CollectionMetricCard spotlight with proportional distribution segments", () => {
    const el = renderNode(
      createElement(CollectionMetricCard, {
        variant: COLLECTION_METRIC_VARIANTS.spotlight,
        label: "Legal sources",
        value: 184,
        context: "All source documents",
        segments: [
          { key: "active", count: 162, toneClassName: "bg-bento-accent" },
          { key: "draft", count: 12, toneClassName: "bg-status-warning" },
          {
            key: "unconfigured",
            count: 10,
            toneClassName: "bg-muted-foreground/50",
          },
        ],
      }),
    );
    assert.match(el.textContent ?? "", /184/);
    assert.ok(el.querySelector(".from-bento-from"));
    assert.ok(el.querySelector(".bg-bento-accent"));
  });

  it("renders interactive CollectionMetricCard indicator and toggles filter state", () => {
    let clicked = 0;
    const el = renderNode(
      createElement(CollectionMetricCard, {
        variant: COLLECTION_METRIC_VARIANTS.indicator,
        tone: COLLECTION_METRIC_TONES.warning,
        label: "Draft",
        value: 12,
        context: "Open draft version",
        isActive: true,
        onClick: () => {
          clicked += 1;
        },
      }),
    );
    const btn = el.querySelector("button");
    assert.ok(btn);
    assert.equal(btn.getAttribute("aria-pressed"), "true");
    assert.ok(el.querySelector(".text-status-warning"));
    act(() => {
      btn.click();
    });
    assert.equal(clicked, 1);
  });

  it("renders LegalSourceLifecycleBadge with semantic status tokens", () => {
    const activeEl = renderNode(
      createElement(LegalSourceLifecycleBadge, {
        status: LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
      }),
    );
    assert.ok(activeEl.querySelector(".bg-status-success-bg"));

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const draftEl = renderNode(
      createElement(LegalSourceLifecycleBadge, {
        status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
      }),
    );
    assert.ok(draftEl.querySelector(".bg-status-warning-bg"));

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const invalidEl = renderNode(
      createElement(LegalSourceLifecycleBadge, {
        status: LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid,
      }),
    );
    assert.ok(invalidEl.querySelector(".bg-status-danger-bg"));
  });
});

const LEGAL_SOURCE_VERSION_LIST_PATH = "/admin/legal-source-versions";

/** Runs a retired route and returns the URL of the redirect it throws. */
async function redirectTarget(render: () => unknown): Promise<string> {
  try {
    await render();
  } catch (error) {
    assert.ok(isRedirectError(error), `expected a redirect, got ${String(error)}`);
    return getURLFromRedirectError(error);
  }
  assert.fail("the retired route rendered instead of redirecting");
}

describe("retired Legal Source admin routes", () => {
  it("/admin/legal-sources redirects to /admin/legal-source-versions", async () => {
    assert.equal(
      await redirectTarget(() => LegalSourcesRoute()),
      LEGAL_SOURCE_VERSION_LIST_PATH,
    );
  });

  it("/admin/legal-sources/<uuid> redirects to the same list", async () => {
    assert.equal(
      // The page ignores the retired source id: every source detail goes to the one list.
      await redirectTarget(() => LegalSourceDetailRoute()),
      LEGAL_SOURCE_VERSION_LIST_PATH,
    );
  });
});

/** Source-level copy that belonged to the removed Legal Source list, detail, edit and deletion surfaces. */
const REMOVED_ADMIN_SOURCE_KEYS = [
  "metadataTitle",
  "metadataDescription",
  "listTitle",
  "listDescription",
  "createSource",
  "createSourceTitle",
  "createSourceDescription",
  "nameLabel",
  "namePlaceholder",
  "slugLabel",
  "slugPlaceholder",
  "descriptionLabel",
  "descriptionPlaceholder",
  "submit",
  "submitting",
  "saveChanges",
  "saving",
  "emptyTitle",
  "emptyDescription",
  "activeVersion",
  "noActiveVersion",
  "latestVersion",
  "sourceLabel",
  "sourceLink",
  "permanentDelete",
  "permanentDeleteTitle",
  "permanentDeleteDescription",
  "loadingDeletionImpact",
  "deletionImpactFailed",
  "deletionCascadeSummary",
  "deletionBlockers",
  "confirmSourceSlug",
  "deleteSlugMismatch",
  "deletionReason",
  "deletionReasonText",
  "deletionReasonRequired",
  "deletingSource",
  "confirmPermanentDelete",
  "deletionReasons",
  "deletionBlockerLabels",
  "errors.slugTaken",
  "errors.deletionBlocked",
  "errors.deletionImpactStale",
  "errors.deletionConfirmationMismatch",
  "errors.deletionIdempotencyConflict",
  "validation.nameRequired",
  "validation.nameTooLong",
  "validation.slugInvalid",
  "validation.slugTooLong",
  "validation.descriptionTooLong",
] as const;

function hasMessagePath(messages: unknown, path: string): boolean {
  let node = messages;
  for (const segment of path.split(".")) {
    if (typeof node !== "object" || node === null || !(segment in node)) {
      return false;
    }
    node = (node as Record<string, unknown>)[segment];
  }
  return true;
}

describe("retired Legal Source admin copy", () => {
  it("no admin source i18n key remains in en and vi", () => {
    for (const [locale, pages] of [
      ["en", enPages],
      ["vi", viPages],
    ] as const) {
      const remaining = REMOVED_ADMIN_SOURCE_KEYS.filter((key) =>
        hasMessagePath(pages.legalSources, key),
      );
      assert.deepEqual(remaining, [], `${locale} still has ${remaining.join(", ")}`);
      assert.equal(
        hasMessagePath(pages.legalLibrary, "sourceNameLabel"),
        false,
        `${locale} still labels a Legal Source name in the Legal Library`,
      );
    }
  });
});
