import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  legalLibraryVersionListSchema,
  legalSourceVersionDetailSchema,
  type LegalLibraryVersionList,
  type LegalSourceLifecycleStatus,
  type LegalSourceVersionSummary,
} from "@lcsp/contracts/legal-source";

import { byText, click, installFetch, render, settle } from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { LegalLibraryVersionsPage } from "../src/features/admin/components/organisms/legal-library-versions-page.tsx";
import { LegalSourceVersionPage } from "../src/features/admin/components/organisms/legal-source-version-page.tsx";
import {
  legalLibraryCatalogSourceOptions,
  formatLegalLibraryVersionLabel,
} from "../src/features/admin/utils/legal-library-version-overview.ts";

setAppLocale("en");

const fixtureData = JSON.parse(
  await readFile(
    new URL(
      "../src/public/assets/mocks/legal-source-management.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as Record<string, unknown>;
const versionList = legalLibraryVersionListSchema.parse(fixtureData.versionList);
const versionDraft = legalSourceVersionDetailSchema.parse(
  fixtureData.versionDraft,
);
const versionActivatable = legalSourceVersionDetailSchema.parse(
  fixtureData.versionActivatable,
);

const LIST_ROUTE = "/api/admin/legal-source-versions";
const VERSION_LIST_HREF = "/admin/legal-source-versions";
// Historical parent metadata is kept here only to verify it never appears in the rendered versions.
const LEGACY_NAME = "Example Records Guide";
const LEGACY_SLUG = "example-records-guide";

function renderPage(node: React.ReactElement) {
  const pushes: string[] = [];
  const router = {
    push: (href: string) => void pushes.push(href),
    replace: () => {},
    back: () => {},
    forward: () => {},
    refresh: () => {},
    prefetch: () => {},
  };
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  const container = render(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </AppRouterContext.Provider>,
  );
  return { container, pushes };
}

function versionHref(id: string) {
  return `${VERSION_LIST_HREF}/${encodeURIComponent(id)}`;
}

test("lists versions newest first with status and counts", async () => {
  const shuffled: LegalLibraryVersionList = {
    ...versionList,
    items: [...versionList.items].reverse(),
  };
  const stub = installFetch({ [`GET ${LIST_ROUTE}`]: shuffled });
  try {
    const { container } = renderPage(<LegalLibraryVersionsPage />);
    await settle();
    const rows = [...container.querySelectorAll("tbody tr")];
    assert.equal(rows.length, 3);
    const expected = [
      {
        id: versionList.items[0]!.id,
        label: "Version 3",
        status: "Draft",
        ready: "2/5",
        chunks: "7",
      },
      {
        id: versionList.items[1]!.id,
        label: "Version 2",
        status: "Active",
        ready: "4/4",
        chunks: "12",
      },
      {
        id: versionList.items[2]!.id,
        label: "Version 1",
        status: "Superseded",
        ready: "3/3",
        chunks: "9",
      },
    ];
    expected.forEach((row, index) => {
      const cells = [...rows[index]!.querySelectorAll("td")].map(
        (cell) => cell.textContent?.trim(),
      );
      assert.equal(cells[0], row.label);
      assert.equal(cells[1], row.status);
      assert.equal(cells[3], row.ready);
      assert.equal(cells[4], row.chunks);
      assert.equal(
        rows[index]!.querySelector("a")?.getAttribute("href"),
        versionHref(row.id),
      );
    });
    assert.ok(byText(container, "h1", "Legal Source Versions"));
  } finally {
    stub.restore();
  }
});

test("Start version is disabled and links to the open draft when one exists", async () => {
  const stub = installFetch({ [`GET ${LIST_ROUTE}`]: versionList });
  try {
    const { container } = renderPage(<LegalLibraryVersionsPage />);
    await settle();
    const start = byText<HTMLButtonElement>(container, "button", "Start new version");
    assert.ok(start);
    assert.equal(start.disabled, true);
    const openDraft = byText<HTMLAnchorElement>(container, "a", "Open draft version");
    assert.ok(openDraft);
    assert.equal(
      openDraft.getAttribute("href"),
      versionHref(versionList.openDraftVersionId!),
    );
    click(start);
    await settle();
    assert.equal(document.body.querySelector("form"), null);
    assert.equal(stub.calls.some((call) => call.method === "POST"), false);
  } finally {
    stub.restore();
  }
});

test("empty state offers to start the first draft", async () => {
  const empty: LegalLibraryVersionList = {
    items: [],
    canCreateVersion: true,
    openDraftVersionId: null,
  };
  const created = {
    ...versionDraft,
    status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
    basedOnVersionId: null,
  };
  const stub = installFetch({
    [`GET ${LIST_ROUTE}`]: empty,
    [`POST ${LIST_ROUTE}`]: created,
  });
  try {
    const { container, pushes } = renderPage(<LegalLibraryVersionsPage />);
    await settle();
    assert.ok(byText(container, "h2", "No Legal Source Versions yet"));
    assert.equal(container.querySelector("table"), null);
    const start = byText<HTMLButtonElement>(
      container,
      "button",
      "Start first draft version",
    );
    assert.ok(start);
    assert.equal(start.disabled, false);
    click(start);
    await settle();
    const form = document.body.querySelector("form");
    assert.ok(form);
    click(form.querySelector('button[type="submit"]'));
    await settle();
    const posts = stub.calls.filter((call) => call.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.url, LIST_ROUTE);
    assert.deepEqual(JSON.parse(posts[0]!.body ?? "null"), {});
    assert.deepEqual(pushes, [versionHref(created.id)]);
  } finally {
    stub.restore();
  }
});

test("no source name or slug is rendered", async () => {
  const stub = installFetch({
    [`GET ${LIST_ROUTE}`]: versionList,
    [`GET ${LIST_ROUTE}/${versionDraft.id}`]: versionDraft,
  });
  try {
    const list = renderPage(<LegalLibraryVersionsPage />);
    const version = renderPage(
      <LegalSourceVersionPage versionId={versionDraft.id} />,
    );
    await settle();
    assert.match(version.container.textContent ?? "", /v2\.0|2\.0/);
    assert.equal(version.container.querySelector("h1")?.textContent, "Version 2.0");
    for (const container of [list.container, version.container]) {
      const text = container.textContent ?? "";
      assert.equal(text.includes(LEGACY_NAME), false);
      assert.equal(text.includes(LEGACY_SLUG), false);
      assert.equal(container.querySelector('a[href^="/admin/legal-sources"]'), null);
    }
  } finally {
    stub.restore();
  }
});

test("version page links back to the version list", async () => {
  const stub = installFetch({
    [`GET ${LIST_ROUTE}`]: versionList,
    [`GET ${LIST_ROUTE}/${versionDraft.id}`]: versionDraft,
  });
  try {
    const { container } = renderPage(
      <LegalSourceVersionPage versionId={versionDraft.id} />,
    );
    await settle();
    const back = container.querySelector(`a[href="${VERSION_LIST_HREF}"]`);
    assert.ok(back);
    assert.equal(back.textContent?.trim(), "Legal Source Versions");
  } finally {
    stub.restore();
  }
});

test("legacy slug-prefixed version labels show only the version number", async () => {
  assert.equal(formatLegalLibraryVersionLabel("legal-library.v3"), "Version 3");
  assert.equal(
    formatLegalLibraryVersionLabel("example-records-guide.v2"),
    "Version 2",
  );
  assert.equal(formatLegalLibraryVersionLabel("luat-ai_viet-nam-v4"), "Version 4");
  assert.equal(formatLegalLibraryVersionLabel("1.0"), "Version 1.0");
  assert.equal(formatLegalLibraryVersionLabel("Release 2026"), "Release 2026");

  const legacyList: LegalLibraryVersionList = {
    ...versionList,
    items: versionList.items.map((item) => ({
      ...item,
      version: item.version.replace("legal-library", LEGACY_SLUG),
    })),
  };
  const legacyDraft = { ...versionDraft, version: `${LEGACY_SLUG}.v3` };
  const stub = installFetch({
    [`GET ${LIST_ROUTE}`]: legacyList,
    [`GET ${LIST_ROUTE}/${legacyDraft.id}`]: legacyDraft,
  });
  try {
    const list = renderPage(<LegalLibraryVersionsPage />);
    const version = renderPage(
      <LegalSourceVersionPage versionId={legacyDraft.id} />,
    );
    await settle();
    const labels = [...list.container.querySelectorAll("tbody tr")].map(
      (row) => row.querySelector("td")?.textContent?.trim(),
    );
    assert.deepEqual(labels, ["Version 3", "Version 2", "Version 1"]);
    assert.match(version.container.textContent ?? "", /Version 3/);
    assert.equal(version.container.querySelector("h1")?.textContent, "Version 3");
    for (const container of [list.container, version.container]) {
      assert.equal((container.textContent ?? "").includes(LEGACY_SLUG), false);
    }
  } finally {
    stub.restore();
  }
});

test("catalog creation offers the active version first and keeps other non-retired versions selectable", () => {
  const active = versionList.items.find(
    (item) => item.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
  )!;
  const retired = {
    ...active,
    id: "retired-version",
    status: LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid,
  };
  // Retired versions stay hidden even if they are newer than the active version.
  const options = legalLibraryCatalogSourceOptions({
    ...versionList,
    items: [...versionList.items, retired],
  });
  assert.deepEqual(options[0], {
    versionId: active.id,
    displayName: formatLegalLibraryVersionLabel(active.version),
    versionName: active.version,
  });
  assert.deepEqual(
    new Set(options.map(({ versionId }) => versionId)),
    new Set(
      versionList.items
        .filter(({ status }) => status !== LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid)
        .map(({ id }) => id),
    ),
  );

  const withoutActive: LegalLibraryVersionList = {
    ...versionList,
    items: versionList.items.filter((item) => item.id !== active.id),
  };
  const newest = [...withoutActive.items].sort(
    (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
  )[0]!;
  assert.equal(
    legalLibraryCatalogSourceOptions(withoutActive)[0]?.versionId,
    newest.id,
  );
  assert.deepEqual(
    legalLibraryCatalogSourceOptions({ ...versionList, items: [] }),
    [],
  );
});

function versionSummary(
  ordinal: number,
  status: LegalSourceLifecycleStatus,
): LegalSourceVersionSummary {
  return {
    id: `${String(ordinal).repeat(8)}-0000-4000-8000-${String(ordinal).repeat(12)}`,
    version: `legal-library.v${ordinal}`,
    status,
    basedOnVersionId: null,
    createdAt: `2026-10-0${ordinal}T09:00:00.000Z`,
    activatedAt: null,
    documentCount: 1,
    readyDocumentCount: 1,
    chunkCount: 1,
  };
}

function libraryWith(items: LegalSourceVersionSummary[]): LegalLibraryVersionList {
  // The server order is deliberately not newest first, so the page must sort it.
  return { items: [...items].reverse(), canCreateVersion: true, openDraftVersionId: null };
}

async function openStartDialog(list: LegalLibraryVersionList) {
  const created = {
    ...versionDraft,
    status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
  };
  const stub = installFetch({
    [`GET ${LIST_ROUTE}`]: list,
    [`POST ${LIST_ROUTE}`]: created,
  });
  const { container } = renderPage(<LegalLibraryVersionsPage />);
  await settle();
  click(byText(container, "button", "Start new version"));
  await settle();
  const form = document.body.querySelector("form");
  assert.ok(form);
  const select = form.querySelector<HTMLSelectElement>("select");
  const options = select
    ? [...select.options].map((option) => [option.value, option.textContent?.trim()])
    : null;
  async function submit() {
    click(form!.querySelector('button[type="submit"]'));
    await settle();
    const posts = stub.calls.filter((call) => call.method === "POST");
    assert.equal(posts.length, 1);
    return JSON.parse(posts[0]!.body ?? "null") as unknown;
  }
  return { stub, form, select, options, submit };
}

test("start dialog defaults to the server's active-first base and never offers an INVALID version", async () => {
  const superseded = versionSummary(1, LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded);
  const active = versionSummary(2, LEGAL_SOURCE_LIFECYCLE_STATUSES.active);
  const invalid = versionSummary(4, LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid);
  const dialog = await openStartDialog(libraryWith([superseded, active, invalid]));
  try {
    assert.ok(dialog.select);
    assert.equal(dialog.select.value, "");
    assert.deepEqual(dialog.options, [
      ["", "Start from the current active version (Version 2)"],
      [superseded.id, "Version 1"],
    ]);
    assert.equal(
      (document.body.textContent ?? "").includes("Start without an earlier version"),
      false,
    );
    assert.deepEqual(await dialog.submit(), {});
  } finally {
    dialog.stub.restore();
  }
});

test("start dialog defaults to the newest SUPERSEDED version when none is active and keeps explicit bases", async () => {
  const older = versionSummary(1, LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded);
  const newer = versionSummary(2, LEGAL_SOURCE_LIFECYCLE_STATUSES.superseded);
  const dialog = await openStartDialog(libraryWith([older, newer]));
  try {
    assert.ok(dialog.select);
    assert.equal(dialog.select.value, "");
    assert.deepEqual(dialog.options, [
      ["", "Start from the latest superseded version (Version 2)"],
      [older.id, "Version 1"],
    ]);
    act(() => {
      dialog.select!.value = older.id;
      dialog.select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    assert.deepEqual(await dialog.submit(), { basedOnVersionId: older.id });
  } finally {
    dialog.stub.restore();
  }
});

test("start dialog offers no base choice when no ACTIVE or SUPERSEDED version exists", async () => {
  const invalid = versionSummary(1, LEGAL_SOURCE_LIFECYCLE_STATUSES.invalid);
  const dialog = await openStartDialog(libraryWith([invalid]));
  try {
    assert.equal(dialog.select, null);
    assert.match(dialog.form.textContent ?? "", /the new draft starts empty/);
    assert.deepEqual(await dialog.submit(), {});
  } finally {
    dialog.stub.restore();
  }
});

async function openActivationReview(listResponse: (url: string) => Promise<Response> | null) {
  const stub = installFetch({
    [`GET ${LIST_ROUTE}/${versionActivatable.id}`]: versionActivatable,
  });
  const stubbed = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const listed = method === "GET" && url.split("?")[0] === LIST_ROUTE ? listResponse(url) : null;
    return listed ?? stubbed(input, init);
  }) as typeof fetch;
  const { container } = renderPage(
    <LegalSourceVersionPage versionId={versionActivatable.id} />,
  );
  await settle();
  click(byText(container, "button", "Review activation"));
  await settle();
  const confirm = byText<HTMLButtonElement>(document.body, "button", "Activate version");
  return { stub, confirm };
}

for (const scenario of [
  {
    name: "loading",
    response: () => new Promise<Response>(() => {}),
    message: /Loading the current active version/,
  },
  {
    name: "failed",
    response: async () =>
      Response.json(
        { ok: false, problem: { code: "INTERNAL_ERROR", status: 500 } },
        { status: 500 },
      ),
    message: /current active version could not be loaded/,
  },
]) {
  test(`activation review blocks confirmation while the active version is ${scenario.name}`, async () => {
    const { stub, confirm } = await openActivationReview(scenario.response);
    try {
      const text = document.body.textContent ?? "";
      assert.match(text, scenario.message);
      assert.equal(text.includes("Not provided by the server"), false);
      assert.ok(confirm);
      assert.equal(confirm.disabled, true);
      click(confirm);
      await settle();
      assert.equal(
        stub.calls.some((call) => call.method === "POST" && call.url.endsWith("/activate")),
        false,
      );
    } finally {
      stub.restore();
    }
  });
}
