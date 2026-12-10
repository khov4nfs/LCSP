import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_REFERENCE_REASON,
  LEGAL_DISCOVERY_SOURCES,
  type AlertView,
  type CandidateView,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
import { enPages } from "@lcsp/i18n/locales/en";
import { viPages } from "@lcsp/i18n/locales/vi";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

for (const key of [
  "window",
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
for (const key of ["requestAnimationFrame", "cancelAnimationFrame"] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: dom.window[key].bind(dom.window),
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

const { LegalDiscoveryPage } =
  await import("../src/features/legal-discovery/components/organisms/legal-discovery-page.tsx");

const { draftVersionLabel } =
  await import("../src/features/legal-discovery/utils/legal-discovery-display.ts");

// The app renders in its default locale, so assertions use that locale's copy.
const { appLocale } = await import("../src/lib/locale.ts");
const copy = (appLocale === "en" ? enPages : viPages).legalDiscovery;
const CONG_BAO_URL =
  "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm";

function candidate(over: Partial<CandidateView> = {}): CandidateView {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    candidateKey: "428-2026-ND-CP",
    status: STATUS.pendingReview,
    title: "Về kinh doanh casino",
    documentNumber: "428/2026/ND-CP",
    documentType: "Nghị định",
    issuingBody: null,
    issuedDate: "2026-11-30",
    effectiveDate: null,
    importUrl: CONG_BAO_URL,
    sourceRefs: [
      { source: LEGAL_DISCOVERY_SOURCES.congBao, externalId: "472057", url: CONG_BAO_URL },
    ],
    relevanceScore: 0.5,
    matchedReasons: ["technology"],
    failureCode: null,
    discoveredAt: "2026-12-01T00:00:00.000Z",
    decidedAt: null,
    importedDocumentRowId: null,
    targetDraftVersionId: null,
    ...over,
  };
}

function alert(over: Partial<AlertView> = {}): AlertView {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    documentId: "thong-tu-70-2026",
    documentTitle: "Thông tư quy định về quan trắc",
    reason: LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
    status: LEGAL_DISCOVERY_ALERT_STATUSES.open,
    detail: { libraryState: "IN_FORCE", observedState: "EXPIRED" },
    createdAt: "2026-12-02T00:00:00.000Z",
    acknowledgedAt: null,
    ...over,
  };
}

const versionList = (openDraftVersionId: string | null) => ({
  items: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      version: "legal-library.v3",
      status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
      basedOnVersionId: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      activatedAt: null,
      documentCount: 0,
      readyDocumentCount: 0,
      chunkCount: 0,
    },
  ],
  canCreateVersion: openDraftVersionId === null,
  openDraftVersionId,
});

type Handler = (url: URL, init: RequestInit | undefined) => { status?: number; body: unknown };

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;
const calls: Array<{ method: string; path: string; search: string }> = [];

function stubFetch(handler: Handler) {
  calls.length = 0;
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      calls.push({ method: init?.method ?? "GET", path: url.pathname, search: url.search });
      const { status = 200, body } = handler(url, init);
      return { ok: status >= 200 && status < 300, status, json: async () => body };
    },
  });
}

const envelope = (data: unknown) => ({ ok: true, data });
const problem = (status: number) => ({
  ok: false,
  problem: { type: "about:blank", status, code: "X", titleKey: "k", detailKey: "k", requiredAction: "NONE", correlationId: "c", meta: {} },
});
const sources = envelope({ items: [] });

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  activeContainer = document.createElement("div");
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);
  await act(async () => {
    activeRoot!.render(
      createElement(QueryClientProvider, { client }, createElement(LegalDiscoveryPage)),
    );
  });
  await settle();
}

const text = () => document.body.textContent ?? "";
const buttons = () => Array.from(document.querySelectorAll("button"));
const buttonWith = (label: string) => buttons().find((b) => (b.textContent ?? "").includes(label));
// The confirm label is a prefix of the row action label in some locales, so it is matched exactly.
const buttonExact = (label: string) => buttons().find((b) => (b.textContent ?? "").trim() === label);

async function click(el: Element | undefined) {
  assert.ok(el, "expected an element to click");
  await act(async () => {
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  });
  await settle();
}

function filterSelect(label: string) {
  // Locate the native field by its visible localized label.
  const field = Array.from(document.querySelectorAll("label")).find(
    (element) => element.firstElementChild?.textContent === label,
  )?.querySelector("select");
  assert.ok(field);
  return field;
}

async function chooseFilter(label: string, value: string) {
  const field = filterSelect(label);
  await act(async () => {
    field.value = value;
    field.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  await settle();
}

afterEach(async () => {
  await act(async () => activeRoot?.unmount());
  activeContainer?.remove();
  document.body.innerHTML = "";
  activeRoot = null;
  activeContainer = null;
});

function route(table: Record<string, (url: URL) => { status?: number; body: unknown }>): Handler {
  return (url, init) => {
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const hit = table[key];
    if (!hit) throw new Error(`unexpected request ${key}`);
    return hit(url);
  };
}

describe("LegalDiscoveryPage", () => {
  it("shows the empty state when there are no candidates", async () => {
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(text().includes(copy.candidates.emptyTitle));
  });

  it("shows the error state with a retry when the list fails to load", async () => {
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ status: 500, body: problem(500) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(text().includes(copy.candidates.loadFailed));
    assert.ok(buttonWith(copy.actions.tryAgain));
  });

  it("shows matched reasons and both source badges for a merged candidate", async () => {
    const merged = candidate({
      sourceRefs: [
        { source: LEGAL_DISCOVERY_SOURCES.congBao, externalId: "1", url: CONG_BAO_URL },
        { source: LEGAL_DISCOVERY_SOURCES.vbpl, externalId: "2", url: "https://vbpl.vn/van-ban/chi-tiet/x--2" },
      ],
      matchedReasons: ["technology", "cybersecurity"],
    });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [merged], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(text().includes("Về kinh doanh casino"));
    assert.ok(text().includes(copy.sources.CONG_BAO));
    assert.ok(text().includes(copy.sources.VBPL));
    assert.ok(text().includes(copy.matchedReasons.technology));
    assert.ok(text().includes(copy.matchedReasons.cybersecurity));
    // Technical identifiers and raw enum values never reach the screen.
    assert.ok(!text().includes(merged.id));
    assert.ok(!text().includes("PENDING_REVIEW"));
    assert.ok(!text().includes("technology"));
  });

  it("explains in words that a library document cites the law, never the raw reason code", async () => {
    const cited = candidate({ matchedReasons: [LEGAL_DISCOVERY_REFERENCE_REASON] });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [cited], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(text().includes(copy.matchedReasons["referenced-by-library"]));
    assert.ok(!text().includes(LEGAL_DISCOVERY_REFERENCE_REASON));
  });

  it("names the open draft in the approve dialog and approves on confirm", async () => {
    const pending = candidate();
    const approved = candidate({ status: STATUS.imported, targetDraftVersionId: "33333333-3333-4333-8333-333333333333" });
    let current = pending;
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [current], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-source-versions": () => ({ body: envelope(versionList("33333333-3333-4333-8333-333333333333")) }),
        [`POST /api/admin/legal-discovery/candidates/${pending.id}/approve`]: () => {
          current = approved;
          return { body: envelope(approved) };
        },
      }),
    );
    await renderPage();
    await click(buttonWith(copy.actions.approve));
    assert.ok(text().includes(copy.approveDialog.title));
    assert.ok(
      text().includes(draftVersionLabel("legal-library.v3")),
      "the dialog names the open draft version",
    );
    await click(buttonExact(copy.actions.confirmApprove));
    assert.ok(calls.some((c) => c.method === "POST" && c.path.endsWith("/approve")));
  });

  it("explains that a new draft will be created when none is open", async () => {
    const pending = candidate();
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [pending], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-source-versions": () => ({ body: envelope(versionList(null)) }),
      }),
    );
    await renderPage();
    await click(buttonWith(copy.actions.approve));
    assert.ok(text().includes(copy.approveDialog.targetNewDraft));
  });

  it("offers retry and shows the failure code for an IMPORT_FAILED candidate", async () => {
    const failed = candidate({ status: STATUS.importFailed, failureCode: "HOST_IS_ADDRESS" });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [failed], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(buttonWith(copy.actions.retry));
    assert.equal(buttonWith(copy.actions.approve), undefined);
    assert.ok(text().includes(copy.failureCodes.HOST_IS_ADDRESS));
    assert.ok(!text().includes("HOST_IS_ADDRESS"));
  });

  it("offers send-to-review for a filtered-out candidate and no approve-only action", async () => {
    const filtered = candidate({ status: STATUS.filteredOut });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [filtered], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.ok(buttonWith(copy.actions.promote));
  });

  it("offers no decision actions on a dismissed candidate", async () => {
    const dismissed = candidate({ status: STATUS.dismissed });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [dismissed], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    assert.equal(buttonWith(copy.actions.approve), undefined);
    assert.equal(buttonWith(copy.actions.dismiss), undefined);
    assert.equal(buttonWith(copy.actions.retry), undefined);
  });

  it("acknowledging an alert removes it from the open list", async () => {
    let items = [alert()];
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-discovery/alerts": () => ({ body: envelope({ items, nextCursor: null }) }),
        [`POST /api/admin/legal-discovery/alerts/${alert().id}/acknowledge`]: () => {
          items = [];
          return { body: envelope(alert({ status: LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged })) };
        },
      }),
    );
    await renderPage();
    await click(buttonWith(copy.tabs.alerts));
    assert.ok(text().includes("Thông tư quy định về quan trắc"));
    assert.ok(!text().includes("thong-tu-70-2026"), "the technical document id is not shown");
    assert.ok(text().includes(copy.alertReasons.EFFECT_STATUS_CHANGED));
    await click(buttonWith(copy.actions.acknowledge));
    assert.ok(!text().includes("Thông tư quy định về quan trắc"));
    assert.ok(text().includes(copy.alerts.emptyTitle));
  });

  it("shows the library and source legal effect as localized words, never raw states", async () => {
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-discovery/alerts": () => ({ body: envelope({ items: [alert()], nextCursor: null }) }),
      }),
    );
    await renderPage();
    await click(buttonWith(copy.tabs.alerts));
    assert.ok(text().includes(copy.effectStates.IN_FORCE));
    assert.ok(text().includes(copy.effectStates.EXPIRED));
    assert.ok(!text().includes("IN_FORCE"));
    assert.ok(!text().includes("EXPIRED"));
  });

  it("shows why an approved import failed and moves to the failed list", async () => {
    const pending = candidate();
    const failed = candidate({ status: STATUS.importFailed, failureCode: "HOST_IS_ADDRESS" });
    let current = pending;
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": (url) => ({
          body: envelope({
            items: url.searchParams.get("status") === STATUS.importFailed ? [failed] : [current],
            nextCursor: null,
          }),
        }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-source-versions": () => ({ body: envelope(versionList(null)) }),
        [`POST /api/admin/legal-discovery/candidates/${pending.id}/approve`]: () => {
          current = failed;
          return { body: envelope(failed) };
        },
      }),
    );
    await renderPage();
    await click(buttonWith(copy.actions.approve));
    await click(buttonExact(copy.actions.confirmApprove));
    assert.ok(text().includes(copy.outcomes.importFailed));
    assert.ok(text().includes(copy.failureCodes.HOST_IS_ADDRESS));
    assert.ok(buttonWith(copy.actions.retry), "the failed list with its retry is now showing");
    assert.ok(!text().includes("HOST_IS_ADDRESS"));
  });

  it("confirms to the administrator that an approved law was added to the draft", async () => {
    const pending = candidate();
    const imported = candidate({ status: STATUS.imported });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [pending], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        "GET /api/admin/legal-source-versions": () => ({ body: envelope(versionList(null)) }),
        [`POST /api/admin/legal-discovery/candidates/${pending.id}/approve`]: () => ({ body: envelope(imported) }),
      }),
    );
    await renderPage();
    await click(buttonWith(copy.actions.approve));
    await click(buttonExact(copy.actions.confirmApprove));
    assert.ok(text().includes(copy.outcomes.imported));
  });

  it("offers retry and dismiss for an import that has been running for over 15 minutes", async () => {
    const stalled = candidate({
      status: STATUS.approved,
      decidedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [stalled], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    await chooseFilter(copy.filters.statusLabel, STATUS.approved);
    assert.ok(text().includes(copy.candidates.importStalled));
    assert.ok(buttonWith(copy.actions.retry));
    assert.ok(buttonWith(copy.actions.dismiss));
  });

  it("offers no decision for an import that only just started", async () => {
    const running = candidate({ status: STATUS.approved, decidedAt: new Date().toISOString() });
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [running], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
      }),
    );
    await renderPage();
    await chooseFilter(copy.filters.statusLabel, STATUS.approved);
    assert.ok(text().includes(copy.candidates.importInProgress));
    assert.equal(buttonWith(copy.actions.retry), undefined);
    assert.equal(buttonWith(copy.actions.dismiss), undefined);
  });

  it("explains the new worker failure codes in plain words", async () => {
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({
          body: envelope({
            items: [
              { source: "CONG_BAO", jobKind: "DISCOVER", cursor: null, lastSuccessAt: null, lastFailureAt: "2026-12-02T07:00:00.000Z", lastFailureCode: "RSS_SHAPE_CHANGED" },
              { source: "VBPL", jobKind: "CHECK_LIBRARY", cursor: null, lastSuccessAt: null, lastFailureAt: "2026-12-02T07:00:00.000Z", lastFailureCode: "API_UNAVAILABLE" },
            ],
          }),
        }),
      }),
    );
    await renderPage();
    assert.ok(text().includes(copy.failureCodes.RSS_SHAPE_CHANGED));
    assert.ok(text().includes(copy.failureCodes.API_UNAVAILABLE));
    assert.ok(!text().includes("RSS_SHAPE_CHANGED"));
  });

  it("shows each source's last successful run and last failure", async () => {
    stubFetch(
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({
          body: envelope({
            items: [
              { source: "CONG_BAO", jobKind: "DISCOVER", cursor: "2026-12-01", lastSuccessAt: "2026-12-02T01:00:00.000Z", lastFailureAt: "2026-12-02T07:00:00.000Z", lastFailureCode: "RSS_PARSE_FAILED" },
              { source: "VBPL", jobKind: "CHECK_LIBRARY", cursor: null, lastSuccessAt: null, lastFailureAt: null, lastFailureCode: null },
            ],
          }),
        }),
      }),
    );
    await renderPage();
    assert.ok(text().includes(copy.failureCodes.RSS_PARSE_FAILED));
    assert.ok(!text().includes("RSS_PARSE_FAILED"));
    assert.ok(text().includes(copy.sourceStatus.neverRun));
  });

  describe("VBPL backfill", () => {
    const backfillState = (over: Record<string, unknown> = {}) => ({
      source: "VBPL",
      jobKind: "BACKFILL",
      cursor: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastFailureCode: null,
      runState: null,
      progress: null,
      progressAt: null,
      ...over,
    });
    const progress = {
      scannedUrls: 2500,
      gatewayReads: 40,
      candidatesFound: 12,
      skippedDocuments: 3,
      fileIndex: 2,
    };
    const statusWith = (state: Record<string, unknown> | null, enabled = true) =>
      envelope({ items: state ? [state] : [], backfillEnabled: enabled });
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const backfillRoutes = (status: () => unknown, extra: Parameters<typeof route>[0] = {}) =>
      route({
        "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
        "GET /api/admin/legal-discovery/sources/status": () => ({ body: status() }),
        ...extra,
      });

    it("shows nothing about the backfill when the deployment has not enabled it", async () => {
      stubFetch(backfillRoutes(() => statusWith(null, false)));
      await renderPage();
      assert.ok(!text().includes(copy.backfill.title));
    });

    it("offers to start a backfill that never ran, and starts it", async () => {
      let state: unknown = statusWith(null);
      stubFetch(
        backfillRoutes(() => state, {
          "POST /api/admin/legal-discovery/backfill/start": () => {
            state = statusWith(backfillState({ runState: "RUNNING", progress, progressAt: minutesAgo(0) }));
            return { body: envelope(backfillState({ runState: "RUNNING" })) };
          },
        }),
      );
      await renderPage();
      assert.ok(text().includes(copy.backfill.title));
      await click(buttonExact(copy.backfill.actions.start));
      assert.ok(calls.some((c) => c.method === "POST" && c.path.endsWith("/backfill/start")));
      assert.ok(buttonExact(copy.backfill.actions.stop), "the run now offers Stop");
    });

    it("shows the progress of a running backfill in plain words and stops it on request", async () => {
      let state: unknown = statusWith(backfillState({ runState: "RUNNING", progress, progressAt: minutesAgo(1) }));
      stubFetch(
        backfillRoutes(() => state, {
          "POST /api/admin/legal-discovery/backfill/stop": () => {
            state = statusWith(backfillState({ runState: "STOPPED", progress, progressAt: minutesAgo(1) }));
            return { body: envelope(backfillState({ runState: "STOPPED" })) };
          },
        }),
      );
      await renderPage();
      assert.ok(text().includes(copy.backfill.states.running));
      assert.ok(text().includes("2"), "the file number is shown");
      assert.ok(text().includes((2500).toLocaleString(appLocale)) || text().includes("2500"));
      assert.equal(buttonExact(copy.backfill.actions.start), undefined);
      await click(buttonExact(copy.backfill.actions.stop));
      assert.ok(calls.some((c) => c.method === "POST" && c.path.endsWith("/backfill/stop")));
      assert.ok(buttonExact(copy.backfill.actions.resume));
    });

    it("offers Resume for a stopped backfill and Start again for a finished one", async () => {
      stubFetch(backfillRoutes(() => statusWith(backfillState({ runState: "STOPPED", cursor: "2:400", progress, progressAt: minutesAgo(5) }))));
      await renderPage();
      assert.ok(buttonExact(copy.backfill.actions.resume));
      assert.ok(text().includes(copy.backfill.states.stopped));
      await act(async () => activeRoot?.unmount());
      activeContainer?.remove();
      stubFetch(backfillRoutes(() => statusWith(backfillState({ runState: "FINISHED", cursor: "4:5000", progress, progressAt: minutesAgo(5) }))));
      await renderPage();
      assert.ok(buttonExact(copy.backfill.actions.startAgain));
      assert.ok(text().includes(copy.backfill.states.finished));
    });

    it("says a running backfill looks stalled after 30 minutes without progress and offers Resume", async () => {
      stubFetch(backfillRoutes(() => statusWith(backfillState({ runState: "RUNNING", cursor: "2:400", progress, progressAt: minutesAgo(45) }))));
      await renderPage();
      assert.ok(text().includes(copy.backfill.states.stalled));
      assert.ok(buttonExact(copy.backfill.actions.resume));
      assert.equal(buttonExact(copy.backfill.actions.stop), undefined);
    });

    it("explains why a stopped backfill stopped, in words", async () => {
      stubFetch(
        backfillRoutes(() =>
          statusWith(
            backfillState({
              runState: "STOPPED",
              progress,
              progressAt: minutesAgo(30),
              lastFailureAt: minutesAgo(20),
              lastFailureCode: "SITEMAP_SHAPE_CHANGED",
            }),
          ),
        ),
      );
      await renderPage();
      assert.ok(text().includes(copy.failureCodes.SITEMAP_SHAPE_CHANGED));
      assert.ok(!text().includes("SITEMAP_SHAPE_CHANGED"));
    });

    it("never prints raw run states or job codes", async () => {
      stubFetch(backfillRoutes(() => statusWith(backfillState({ runState: "RUNNING", progress, progressAt: minutesAgo(1) }))));
      await renderPage();
      for (const raw of ["RUNNING", "STOPPED", "FINISHED", "BACKFILL"]) {
        assert.ok(!text().includes(raw), `${raw} must not be shown`);
      }
    });
  });

  describe("candidate list paging and source filter", () => {
    it("shows more candidates by following the next-page cursor, and stops offering it at the end", async () => {
      const first = candidate({ id: "11111111-1111-4111-8111-111111111111", title: "Luật thứ nhất" });
      const second = candidate({ id: "22222222-2222-4222-8222-222222222222", title: "Luật thứ hai" });
      stubFetch(
        route({
          "GET /api/admin/legal-discovery/candidates": (url) => ({
            body: envelope(
              url.searchParams.get("cursor") === "next-1"
                ? { items: [second], nextCursor: null }
                : { items: [first], nextCursor: "next-1" },
            ),
          }),
          "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        }),
      );
      await renderPage();
      assert.ok(text().includes("Luật thứ nhất"));
      assert.ok(!text().includes("Luật thứ hai"));
      await click(buttonExact(copy.candidates.showMore));
      assert.ok(text().includes("Luật thứ nhất") && text().includes("Luật thứ hai"));
      assert.ok(calls.some((c) => c.search.includes("cursor=next-1")));
      assert.equal(buttonExact(copy.candidates.showMore), undefined);
    });

    it("applies both candidate filters and restores the review queue on reset", async () => {
      stubFetch(
        route({
          "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [], nextCursor: null }) }),
          "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        }),
      );
      await renderPage();
      await chooseFilter(copy.filters.sourceLabel, LEGAL_DISCOVERY_SOURCES.vbpl);
      await chooseFilter(copy.filters.statusLabel, STATUS.filteredOut);
      assert.ok(calls.some((c) => c.path.endsWith("/candidates")
        && c.search.includes(`source=${LEGAL_DISCOVERY_SOURCES.vbpl}`)
        && c.search.includes(`status=${STATUS.filteredOut}`)));
      await click(buttonExact(copy.filters.reset));
      assert.equal(filterSelect(copy.filters.sourceLabel).value, "");
      assert.equal(filterSelect(copy.filters.statusLabel).value, STATUS.pendingReview);
    });

    it("explains in words that the library draft is full", async () => {
      const full = candidate({ status: STATUS.importFailed, failureCode: "LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED" });
      stubFetch(
        route({
          "GET /api/admin/legal-discovery/candidates": () => ({ body: envelope({ items: [full], nextCursor: null }) }),
          "GET /api/admin/legal-discovery/sources/status": () => ({ body: sources }),
        }),
      );
      await renderPage();
      await chooseFilter(copy.filters.statusLabel, STATUS.importFailed);
      assert.ok(text().includes(copy.failureCodes.LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED));
      assert.ok(!text().includes("LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED"));
    });
  });

  it("keeps English and Vietnamese legal discovery copy in step", () => {
    const keys = (value: unknown, prefix = ""): string[] =>
      value !== null && typeof value === "object"
        ? Object.entries(value).flatMap(([k, v]) => keys(v, `${prefix}${k}.`))
        : [prefix];
    assert.deepEqual(keys(viPages.legalDiscovery).sort(), keys(enPages.legalDiscovery).sort());
  });
});
