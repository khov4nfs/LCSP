import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
import {
  LEGAL_SOURCE_ERROR_CODES,
  LEGAL_SOURCE_IMPORT_REJECTION_REASONS,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES,
  LEGAL_SOURCE_STRUCTURE_PROFILES,
  LEGAL_SOURCE_CHUNK_STATUSES,
  activeLegalLibrarySchema,
  legalLibraryVersionListSchema,
  legalSourceChunkPageSchema,
  legalSourceVersionDetailSchema,
} from "@lcsp/contracts/legal-source";

import {
  byText,
  buttons,
  click,
  installFetch,
  render,
  settle,
} from "./support/dom.ts";
import { setAppLocale } from "../src/lib/locale.ts";
import { complianceRuleSetResultSchema, complianceRuleSetHistorySchema } from "@lcsp/contracts/compliance-rule-set";
import { getActiveRuleDisplayTitle, mapActiveDocumentRules } from "../src/features/admin/components/organisms/legal-source-active-rules.tsx";
import { projectAssessmentRuleDetails } from "../src/features/admin/components/molecules/assessment-rule-details.tsx";
import { LEGAL_SOURCE_QUERY_KEYS } from "../src/lib/api/legal-source-queries.ts";
import { LegalLibraryVersionsPage } from "../src/features/admin/components/organisms/legal-library-versions-page.tsx";
import { LegalSourceVersionPage, shortVersionLabel } from "../src/features/admin/components/organisms/legal-source-version-page.tsx";
import { LegalSourceChunkInspectorPage } from "../src/features/admin/components/organisms/legal-source-chunk-inspector-page.tsx";
import { LegalSourceUploadForm } from "../src/features/admin/components/molecules/legal-source-upload-form.tsx";
import { LegalSourceImportForm } from "../src/features/admin/components/molecules/legal-source-import-form.tsx";
import { LegalLibraryPage } from "../src/features/legal-library/components/organisms/legal-library-page.tsx";
import { LegalDocumentReaderPage } from "../src/features/legal-library/components/organisms/legal-document-reader-page.tsx";
import { importLegalSourceDocumentFormSchema } from "../src/features/admin/schemas/legal-source-form-schemas.ts";
import { legalSourceEffectFormSchema } from "../src/features/admin/schemas/legal-source-effect-form-schema.ts";

const fixtureText = await readFile(
  new URL(
    "../src/public/assets/mocks/legal-source-management.json",
    import.meta.url,
  ),
  "utf8",
);
const fixtureData = JSON.parse(fixtureText) as Record<string, unknown>;
const fixtures = {
  versionDraft: legalSourceVersionDetailSchema.parse(fixtureData.versionDraft),
  versionActive: legalSourceVersionDetailSchema.parse(
    fixtureData.versionActive,
  ),
  versionActivatable: legalSourceVersionDetailSchema.parse(
    fixtureData.versionActivatable,
  ),
  versionList: legalLibraryVersionListSchema.parse(fixtureData.versionList),
  library: activeLegalLibrarySchema.parse(fixtureData.library),
  chunksPageOne: legalSourceChunkPageSchema.parse(fixtureData.chunksPageOne),
  chunksPageTwo: legalSourceChunkPageSchema.parse(fixtureData.chunksPageTwo),
};

test("source import form preserves provision status provenance and rejects unsupported certainty", () => {
  const parsed = importLegalSourceDocumentFormSchema.safeParse({
    url: "https://example.test/source.pdf",
    title: "",
    structureProfile: LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO,
    sourceEffectStatus: "",
    effectiveDate: "",
    provisionStatusesJson: JSON.stringify({
      "Article 1": {
        status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
        sourceRef: "metadata page 2",
      },
      "Article 2": { status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN },
    }),
  });
  assert.equal(parsed.success, true);
  if (!parsed.success) return;
  assert.deepEqual(parsed.data.provisionStatuses, {
    "Article 1": {
      status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      sourceRef: "metadata page 2",
    },
    "Article 2": { status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN },
  });

  const missingProvenance = importLegalSourceDocumentFormSchema.safeParse({
    url: "https://example.test/source.pdf",
    title: "",
    structureProfile: LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO,
    sourceEffectStatus: "",
    effectiveDate: "",
    provisionStatusesJson: JSON.stringify({
      "Article 1": { status: LEGAL_SOURCE_CHUNK_STATUSES.REPEALED },
    }),
  });
  assert.equal(missingProvenance.success, false);
});

test("draft effect metadata requires evidence for known statuses and keeps missing status unknown", () => {
  const known = legalSourceEffectFormSchema.safeParse({
    status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
    sourceRef: "official metadata, section 4",
    effectiveDate: "2026-03-01",
    provisionStatuses: JSON.stringify({
      "art-9": {
        status: LEGAL_SOURCE_CHUNK_STATUSES.REPEALED,
        sourceRef: "source article 12",
      },
    }),
  });
  assert.equal(known.success, true);
  if (known.success) {
    assert.equal(known.data.status, LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE);
    assert.equal(
      known.data.provisionStatuses["art-9"]?.status,
      LEGAL_SOURCE_CHUNK_STATUSES.REPEALED,
    );
  }

  const unknown = legalSourceEffectFormSchema.safeParse({
    status: LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN,
    sourceRef: "",
    effectiveDate: "",
    provisionStatuses: "",
  });
  assert.equal(unknown.success, true);
  if (unknown.success) {
    assert.equal(unknown.data.status, LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN);
    assert.equal(unknown.data.effectiveDate, null);
    assert.deepEqual(unknown.data.provisionStatuses, {});
  }

  assert.equal(
    legalSourceEffectFormSchema.safeParse({
      status: LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
      sourceRef: "",
      effectiveDate: "",
      provisionStatuses: "",
    }).success,
    false,
  );
});

setAppLocale("en");

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
}

function renderWithClient(
  node: React.ReactElement,
  client = createQueryClient(),
) {
  return {
    client,
    container: render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    ),
  };
}

function buttonByText(container: ParentNode, text: string) {
  return byText<HTMLButtonElement>(container, "button", text);
}

function setInputValue(
  input: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    input instanceof window.HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
}

function selectFile(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [file],
  });
  act(() => {
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
}

function installFetchHandler(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
) {
  const original = globalThis.fetch;
  globalThis.fetch = handler as typeof fetch;
  return () => void (globalThis.fetch = original);
}

function failedResult(code: string, status: number, reason?: string) {
  return Response.json(
    {
      ok: false,
      problem: {
        code,
        status,
        ...(reason ? { meta: { reason } } : {}),
      },
    },
    { status },
  );
}

test("Legal Source Versions list uses API data and shows no source name", async () => {
  const stub = installFetch({
    "GET /api/admin/legal-source-versions": fixtures.versionList,
  });
  try {
    const router = {
      push: () => {},
      replace: () => {},
      back: () => {},
      forward: () => {},
      refresh: () => {},
      prefetch: () => {},
    };
    const { container } = renderWithClient(
      <AppRouterContext.Provider value={router as never}>
        <LegalLibraryVersionsPage />
      </AppRouterContext.Provider>,
    );
    await settle();
    const rows = [...container.querySelectorAll("tbody tr")].map(
      (row) => row.querySelector("a")?.textContent,
    );
    assert.deepEqual(rows, ["Version 3", "Version 2", "Version 1"]);
    assert.ok(
      container.querySelector(
        `a[href="/admin/legal-source-versions/${fixtures.versionList.items[0]!.id}"]`,
      ),
    );
    assert.doesNotMatch(container.textContent ?? "", /Example Records Guide/);
    assert.doesNotMatch(container.textContent ?? "", /Create Legal Source/);
    assert.equal(
      container.querySelector('a[href^="/admin/legal-sources"]'),
      null,
    );
  } finally {
    stub.restore();
  }
});

test("version page renders each ingestion state, migrated rows and conditional polling", async () => {
  const versionId = fixtures.versionDraft.id;
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${versionId}`]:
      fixtures.versionDraft,
  });
  try {
    const client = createQueryClient();
    const { container } = renderWithClient(
      <LegalSourceVersionPage versionId={versionId} />,
      client,
    );
    await settle();
    for (const state of ["Pending", "Processing", "Ready", "Failed"]) {
      assert.ok(container.textContent?.includes(state));
    }
    assert.match(container.textContent ?? "", /Migrated Source Note/);
    assert.match(container.textContent ?? "", /Import provenance/);
    assert.match(container.textContent ?? "", /SHA-256/);
    const migratedRow = [...container.querySelectorAll("tbody tr")].find(
      (row) => row.textContent?.includes("Migrated Source Note"),
    );
    assert.ok(migratedRow);
    assert.equal(migratedRow.querySelector('a[href$="/original"]'), null);

    const query = client.getQueryCache().find({
      queryKey: LEGAL_SOURCE_QUERY_KEYS.version(versionId),
    });
    assert.ok(query);
    const interval = Reflect.get(query.options, "refetchInterval") as (
      candidate: unknown,
    ) => number | false;
    assert.equal(typeof interval, "function");
    if (typeof interval === "function") {
      // Match ingestion polling while a file is pending, then verify polling stops.
      assert.equal(interval(query), 1500);
      client.setQueryData(
        LEGAL_SOURCE_QUERY_KEYS.version(versionId),
        fixtures.versionActivatable,
      );
      assert.equal(interval(query), false);
    }
  } finally {
    stub.restore();
  }
});

test("missing referenced documents are available only inside collapsed version details", async () => {
  const versionId = fixtures.versionDraft.id;
  const instrument = "Luật Dữ liệu số 60/2024/QH15";
  // Use the same version response as the documents table with a missing reference supplied by the API.
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${versionId}`]: {
      ...fixtures.versionDraft,
      missingReferencedInstruments: [instrument],
    },
  });
  try {
    const { container } = renderWithClient(
      <LegalSourceVersionPage versionId={versionId} />,
    );
    await settle();
    const documents = container.querySelector("#source-version-documents");
    const details = [...container.querySelectorAll("details")].find((panel) =>
      panel.textContent?.includes(instrument),
    );
    // Narrow the section before checking its table and disclosure order.
    assert.ok(documents);
    assert.ok(documents.querySelector("table"));
    assert.ok(details, "the missing reference is inside a disclosure");
    assert.equal(details.open, false);
    assert.equal(documents.textContent?.includes(instrument), false);
    assert.ok(
      documents.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  } finally {
    stub.restore();
  }
});

test("ACTIVE version is read-only and hides controls the API disallows", async () => {
  const versionId = fixtures.versionActive.id;
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${versionId}`]:
      fixtures.versionActive,
  });
  try {
    const { container } = renderWithClient(
      <LegalSourceVersionPage versionId={versionId} />,
    );
    await settle();
    assert.match(container.textContent ?? "", /This version is read-only\./);
    assert.equal(
      container.querySelector("h1")?.textContent,
      `Version ${fixtures.versionActive.version}`,
    );
    assert.equal(container.querySelectorAll("h1").length, 1);
    assert.ok(buttonByText(container, "Build rules"));
    // Active versions expose the published rules tab before the build workflow.
    assert.ok(buttonByText(container, "Active rules"));
    assert.equal(buttonByText(container, "Active rules")?.getAttribute("aria-pressed"), "false");
    for (const label of [
      "Add document",
      "Activate version",
      "Discard draft",
      "Retry ingestion",
      "Remove document",
    ]) {
      assert.equal(buttonByText(container, label), null);
    }
    const migratedRow = [...container.querySelectorAll("tbody tr")].find(
      (row) => row.textContent?.includes("Active Source Note"),
    );
    assert.ok(migratedRow);
    assert.equal(migratedRow.querySelector('a[href$="/original"]'), null);
  } finally {
    stub.restore();
  }
});

test("activation review stays disabled while the server reports the official-corpus blocker", async () => {
  const blocked = {
    ...fixtures.versionActivatable,
    // Name the server-rejected original inside the review dialog, not just on the underlying page.
    documents: fixtures.versionActivatable.documents.map((doc) => ({...doc, officialOriginalAdmitted: false})),
    blockers: ["OFFICIAL_CORPUS_REQUIRED"],
    canActivate: false,
  };
  const versionId = blocked.id;
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${versionId}`]: blocked,
    "GET /api/admin/legal-source-versions": fixtures.versionList,
  });
  try {
    const { container } = renderWithClient(<LegalSourceVersionPage versionId={versionId} />);
    await settle();
    click(buttonByText(container, "Review activation"));
    await settle();
    assert.match(
      document.body.textContent ?? "",
      /not the configured official Vietnamese originals/,
    );
    assert.match(document.querySelector('[role="dialog"]')?.textContent ?? "", /Activatable Source Note/);
    const confirm = buttons(document.body).find(
      (button) => button.textContent?.trim() === "Activate version",
    );
    assert.ok(confirm);
    assert.equal(confirm.disabled, true);
    assert.equal(
      stub.calls.some(
        (call) => call.method === "POST" && call.url.endsWith("/activate"),
      ),
      false,
    );
  } finally {
    stub.restore();
  }
});

test("activation review activates a version the server reports as ready", async () => {
  const ready = fixtures.versionActivatable;
  const versionId = ready.id;
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${versionId}`]: ready,
    "GET /api/admin/legal-source-versions": fixtures.versionList,
    [`POST /api/admin/legal-source-versions/${versionId}/activate`]: {
      ...ready,
      status: "ACTIVE",
      blockers: ["VERSION_NOT_DRAFT"],
      canActivate: false,
    },
  });
  try {
    const { container } = renderWithClient(<LegalSourceVersionPage versionId={versionId} />);
    await settle();
    click(buttonByText(container, "Review activation"));
    await settle();
    const confirm = buttons(document.body).find(
      (button) => button.textContent?.trim() === "Activate version",
    );
    assert.ok(confirm);
    assert.equal(confirm.disabled, false);
    click(confirm);
    await settle();
    assert.equal(
      stub.calls.filter(
        (call) => call.method === "POST" && call.url.endsWith("/activate"),
      ).length,
      1,
    );
  } finally {
    stub.restore();
  }
});

test("upload form sends multipart fields and raw API call is validated by the client schema", async () => {
  const document = fixtures.versionDraft.documents[0];
  let requestBody: FormData | null = null;
  let requestUrl = "";
  const restore = installFetchHandler(async (input, init) => {
    requestUrl = String(input);
    requestBody = init?.body instanceof FormData ? init.body : null;
    return Response.json({ ok: true, data: document });
  });
  try {
    const versionId = fixtures.versionDraft.id;
    const { container } = renderWithClient(
      <LegalSourceUploadForm versionId={versionId} />,
    );
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(fileInput);
    selectFile(
      fileInput,
      new File(["synthetic text"], "neutral.txt", { type: "text/plain" }),
    );
    // Title, effective status, effective date, and provision status JSON are extracted from the file header instead of manual form inputs.
    assert.equal(container.querySelector("#legal-source-document-title"), null);
    assert.equal(container.querySelector("#legal-source-effect-status"), null);
    assert.equal(container.querySelector("#legal-source-effective-date"), null);
    assert.equal(
      container.querySelector("#legal-source-provision-statuses"),
      null,
    );
    click(buttonByText(container, "Upload document"));
    await settle();
    assert.match(
      requestUrl,
      new RegExp(
        `/api/admin/legal-source-versions/${versionId}/documents/upload`,
      ),
    );
    assert.ok(requestBody);
    assert.equal((requestBody as FormData).get("file") instanceof File, true);
    assert.equal(
      (requestBody as FormData).get("structureProfile"),
      LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO,
    );
  } finally {
    restore();
  }
});

test("upload surfaces a friendly duplicate-document error", async () => {
  const restore = installFetchHandler(async () =>
    failedResult(LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.documentDuplicate, 409),
  );
  try {
    const { container } = renderWithClient(
      <LegalSourceUploadForm versionId={fixtures.versionDraft.id} />,
    );
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(fileInput);
    selectFile(
      fileInput,
      new File(["synthetic text"], "neutral.txt", { type: "text/plain" }),
    );
    click(buttonByText(container, "Upload document"));
    await settle();
    assert.match(
      container.textContent ?? "",
      /This document has already been added\./,
    );
  } finally {
    restore();
  }
});

test("upload surfaces an unsupported document type error", async () => {
  const restore = installFetchHandler(async () =>
    failedResult(
      LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.documentUnsupportedMediaType,
      415,
    ),
  );
  try {
    const { container } = renderWithClient(
      <LegalSourceUploadForm versionId={fixtures.versionDraft.id} />,
    );
    const fileInput =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    assert.ok(fileInput);
    selectFile(
      fileInput,
      new File(["synthetic binary"], "neutral.bin", {
        type: "application/octet-stream",
      }),
    );
    click(buttonByText(container, "Upload document"));
    await settle();
    assert.match(
      container.textContent ?? "",
      /This file type is not supported\./,
    );
  } finally {
    restore();
  }
});

test("URL import sends its request shape and maps a URL rejection reason", async () => {
  let requestBody: string | null = null;
  const restore = installFetchHandler(async (_input, init) => {
    requestBody = typeof init?.body === "string" ? init.body : null;
    return failedResult(
      LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.importUrlRejected,
      422,
      LEGAL_SOURCE_IMPORT_REJECTION_REASONS.SCHEME_NOT_HTTPS,
    );
  });
  try {
    const { container } = renderWithClient(
      <LegalSourceImportForm versionId={fixtures.versionDraft.id} />,
    );
    const url = container.querySelector<HTMLInputElement>(
      "#legal-source-import-url",
    );
    assert.ok(url);
    setInputValue(url, "http://example.org/document.txt");
    click(buttonByText(container, "Import document"));
    await settle();
    assert.ok(requestBody);
    const request = JSON.parse(requestBody as string) as Record<
      string,
      unknown
    >;
    assert.equal(request.url, "http://example.org/document.txt");
    assert.equal(
      request.structureProfile,
      LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO,
    );
    assert.match(container.textContent ?? "", /Use an HTTPS URL\./);
  } finally {
    restore();
  }
});

test("chunk inspector pages through the API", async () => {
  const documentRowId = fixtures.versionDraft.documents[0].id;
  const calls: string[] = [];
  const restore = installFetchHandler(async (input) => {
    const url = String(input);
    calls.push(url);
    const requestedPage = new URL(url, "http://localhost").searchParams.get(
      "page",
    );
    return Response.json({
      ok: true,
      data:
        requestedPage === "2" ? fixtures.chunksPageTwo : fixtures.chunksPageOne,
    });
  });
  try {
    const { container } = renderWithClient(
      <LegalSourceChunkInspectorPage
        versionId={fixtures.versionDraft.id}
        documentRowId={documentRowId}
      />,
    );
    await settle();
    assert.match(
      container.textContent ?? "",
      /Synthetic first provision content\./,
    );
    // Technical metadata (effect status, source ref, raw locator ID, SHA-256 hash) is omitted in the hierarchical view.
    assert.doesNotMatch(container.textContent ?? "", /Effective/);
    assert.doesNotMatch(
      container.textContent ?? "",
      /Schedule A, section 1/,
    );
    click(buttonByText(container, "Next page"));
    await settle();
    assert.match(
      container.textContent ?? "",
      /Synthetic second provision content\./,
    );
    assert.ok(
      calls.some(
        (url) =>
          new URL(url, "http://localhost").searchParams.get("page") === "2",
      ),
    );
  } finally {
    restore();
  }
});

test("Legal Library and document reader render active API data and the empty state", async () => {
  const document = fixtures.library.documents[0];
  const stub = installFetch({
    "GET /api/legal-library": fixtures.library,
    [`GET /api/legal-library/documents/${document.id}/chunks`]:
      fixtures.chunksPageOne,
  });
  try {
    const { container: list } = renderWithClient(<LegalLibraryPage />);
    await settle();
    assert.match(list.textContent ?? "", /Active Source Note/);
    assert.doesNotMatch(list.textContent ?? "", /Example Records Guide/);
    assert.match(list.textContent ?? "", /Open official source/);
    assert.doesNotMatch(
      list.textContent ?? "",
      /Risk level|Processed legal risk/i,
    );

    const { container: reader } = renderWithClient(
      <LegalDocumentReaderPage documentRowId={document.id} />,
    );
    await settle();
    assert.match(
      reader.textContent ?? "",
      /Synthetic first provision content\./,
    );
    assert.equal(reader.querySelector("iframe"), null);
    assert.equal(
      reader.querySelector("header p")?.textContent,
      `Legal Source Version ${fixtures.library.version}`,
    );
    assert.doesNotMatch(reader.textContent ?? "", /Example Records Guide/);
  } finally {
    stub.restore();
  }

  const emptyResponse = failedResult(
    LEGAL_SOURCE_ERROR_CODES.activeLegalSourceNotFound,
    404,
  );
  const emptyStub = installFetch({ "GET /api/legal-library": emptyResponse });
  try {
    const { container } = renderWithClient(<LegalLibraryPage />);
    await settle();
    assert.match(container.textContent ?? "", /No active Legal Source Version/);
  } finally {
    emptyStub.restore();
  }
});

test("pinned assessment reader eyebrow shows the version label, not a source name", async () => {
  const assessmentId = "assessment-1";
  const document = fixtures.library.documents[0]!;
  const pinned = {
    assessmentId,
    legalSourceVersionId: fixtures.versionList.items[0]!.id,
    sourceName: "Pinned Parent Source Name",
    version: "legal-library.v3",
    document: {
      id: document.id,
      documentId: document.documentId,
      title: document.title,
      sourceUrl: document.sourceUrl,
      sourceEffectStatus: document.sourceEffectStatus,
      effectiveDate: document.effectiveDate,
      chunkCount: document.chunkCount,
      hasOriginal: document.hasOriginal,
    },
    chunks: fixtures.chunksPageOne,
    matchedLocator: null,
  };
  const stub = installFetch({
    "GET /api/legal-library": fixtures.library,
    [`GET /api/assessments/${assessmentId}/legal-sources/${document.id}/chunks`]:
      pinned,
  });
  try {
    const { container } = renderWithClient(
      <LegalDocumentReaderPage
        documentRowId={document.id}
        assessmentId={assessmentId}
      />,
    );
    await settle();
    const header = container.querySelector("header");
    assert.ok(header);
    assert.equal(header.querySelector("h1")?.textContent, document.title);
    assert.equal(
      header.querySelector("p")?.textContent,
      "Legal Source Version v3",
    );
    assert.doesNotMatch(container.textContent ?? "", /Pinned Parent Source Name/);
    assert.doesNotMatch(container.textContent ?? "", /Legal Source:/);
  } finally {
    stub.restore();
  }
});

test("Legal Source version page renders CHUNK_LIMIT_EXCEEDED failure with guidance to split", async () => {
  const versionWithOverlimitDoc = {
    ...fixtures.versionDraft,
    documents: [
      {
        ...fixtures.versionDraft.documents[0],
        ingestionState: "FAILED" as const,
        failureCode: "CHUNK_LIMIT_EXCEEDED",
      },
    ],
  };
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${fixtures.versionDraft.id}`]:
      versionWithOverlimitDoc,
  });
  try {
    const { container } = renderWithClient(
      <LegalSourceVersionPage versionId={fixtures.versionDraft.id} />,
    );
    await settle();
    assert.match(
      container.textContent ?? "",
      /The document exceeded the 20,000 provision limit\. Please split the document by chapters or legal parts\./,
    );
  } finally {
    stub.restore();
  }
});

 test("version labels omit repeated source slugs without changing non-slug labels", () => {
  assert.equal(shortVersionLabel("luat-ai-viet-nam.v1", "luat-ai-viet-nam"), "v1");
  assert.equal(shortVersionLabel("example-records-guide.v2", "legal-library"), "v2");
  assert.equal(shortVersionLabel("legacy-source_v3.1", ""), "v3.1");
  assert.equal(shortVersionLabel("2.0", "example"), "2.0");
  assert.equal(shortVersionLabel("Release 2026", "example"), "Release 2026");
});


test("published rules are visible by document on the default version view without build or result actions", async () => {
  const result = complianceRuleSetResultSchema.parse(JSON.parse(await readFile(new URL("../src/public/assets/mocks/admin-compliance-rule-set-result.json", import.meta.url), "utf8")));
  const version = fixtures.versionActive;
  result.ruleSet.legalRequirements[0]!.operativePropositions = [{
    actor: "Operator", modality: "PROHIBITION", action: "để lộ thông tin bắt buộc bảo mật.", sourceRefs: [],
  }];
  result.ruleSet.legalRequirements[0]!.title = "Nghị định 134 - art-7::cl-2::pt-d";
  result.ruleSet.legalRequirements[0]!.proposition = "Không được tạo ra hoặc phổ biến nội dung giả mạo có khả năng gây nguy hại nghiêm trọng.";
  result.ruleSet.legalRequirements[0]!.qualifiers = ["Hành vi gây tổn hại nghiêm trọng."];
  result.ruleSet.assessmentRules[0]!.investigationGoals = ["Xác định luồng dữ liệu liên quan."];
  result.ruleSet.legalRequirements[0]!.sources[0]!.locator = "art-7::cl-2::pt-d";
  const document = version.documents[0]!;
  const originalDocumentId = result.legalSourceVersion.documents[0]!.documentId;
  result.ruleSet.legalSourceVersionId = version.id;
  result.legalSourceVersion.legalSourceVersionId = version.id;
  for (const item of [...result.ruleSet.legalRequirements, ...result.ruleSet.assessmentRules]) {
    for (const source of item.sources) {
      if (source.documentId === originalDocumentId) source.documentId = document.documentId;
    }
  }
  const history = complianceRuleSetHistorySchema.parse({
    preparation: {
      legalSourceVersionId: version.id, legalSourceVersion: version.version,
      activeRuleSetVersionId: result.ruleSet.ruleSetVersionId, canStart: false, canReplace: true,
      refusalReason: null, currentRun: null,
    },
    ruleSets: [{
      ruleSetVersionId: result.ruleSet.ruleSetVersionId, version: result.ruleSet.version,
      legalSourceVersionId: version.id, ruleSetDigest: result.ruleSet.ruleSetDigest,
      lifecycleState: result.ruleSet.lifecycleState, activatedAt: result.ruleSet.activatedAt,
      legalSourceVersion: version.version, createdAt: result.createdAt, supersededAt: null,
      legalRequirementCount: result.ruleSet.legalRequirements.length,
      assessmentRuleCount: result.ruleSet.assessmentRules.length,
    }],
    preparations: [],
  });
  const cited = result.ruleSet.legalRequirements[0]!.sources[0]!;
  const stub = installFetch({
    [`GET /api/admin/legal-source-versions/${version.id}/documents/${document.id}/chunks`]: {
      items: [{
        id: cited.chunkId,
        locator: cited.locator,
        content: "d) Hành vi gây tổn hại nghiêm trọng.",
        contentSha256: cited.contentSha256,
        hierarchy: { articleTitle: "Các hành vi bị nghiêm cấm" },
        legalEffectStatus: "EFFECTIVE",
        legalStatusSourceRef: null,
        pageStart: null,
        pageEnd: null,
      }],
      total: 1,
      page: 1,
      pageSize: 1,
    },
    [`GET /api/admin/legal-source-versions/${version.id}`]: version,
    "GET /api/admin/legal-source-versions": fixtures.versionList,
    "GET /api/admin/compliance-rule-sets": history,
    [`GET /api/admin/compliance-rule-sets/${result.ruleSet.ruleSetVersionId}`]: result,
  });
  try {
    const { container } = renderWithClient(<LegalSourceVersionPage versionId={version.id} />);
    await settle();
    assert.equal(buttonByText(container, "Documents")?.getAttribute("aria-pressed"), "true");
    click(buttonByText(container, "Active rules"));
    await settle();
    await settle();
    assert.equal(buttonByText(container, "Active rules")?.getAttribute("aria-pressed"), "true");
    const section = container.querySelector('[data-testid="legal-source-active-rules"]');
    assert.ok(section);
    assert.match(section.textContent ?? "", /Active rules/);
    const details = section.querySelector('[data-testid="active-assessment-details"]');
    assert.ok(details);
    assert.ok(details.textContent?.includes("Hành vi gây tổn hại nghiêm trọng."));
    assert.ok(details.textContent?.includes("Xác định luồng dữ liệu liên quan."));
    assert.ok(!details.textContent?.includes("Để lộ thông tin bắt buộc bảo mật."));
    assert.doesNotMatch(details.textContent ?? "", /Assessment Rules|Compliance criteria/);
    assert.equal(buttonByText(container, "Results"), null);
    assert.doesNotMatch(details.textContent ?? "", /sha256|Applicability logic|LegalRequirement:/i);
    assert.ok(details.querySelectorAll("li").length >= 2);
    const row = section.querySelector('[data-testid="active-rule-mapping"]');
    assert.equal(row?.firstElementChild?.firstElementChild?.tagName, "A");
    const headings = [...(row?.querySelector("a")?.querySelectorAll("p") ?? [])].map((node) => node.textContent);
    assert.deepEqual(headings, [
      "Điều 7. Các hành vi bị nghiêm cấm",
      "Khoản 2",
      "Điểm d. Hành vi gây tổn hại nghiêm trọng.",
    ]);
    assert.doesNotMatch(section.textContent ?? "", /art-7::cl-2::pt-d/);
    assert.ok(!section.textContent?.includes(result.ruleSet.assessmentRules[0]!.assessmentRuleId));
    assert.equal(stub.calls.some((call) => call.method === "POST"), false);
    assert.equal(mapActiveDocumentRules(result.ruleSet, version.id, document.documentId).length, 1);
    assert.deepEqual(mapActiveDocumentRules(result.ruleSet, version.id, "other-document"), []);
    assert.deepEqual(mapActiveDocumentRules(result.ruleSet, "other-version", document.documentId), []);
    assert.deepEqual(mapActiveDocumentRules({ ...result.ruleSet, lifecycleState: "SUPERSEDED" }, version.id, document.documentId), []);
  } finally {
    stub.restore();
  }
});


test("assessment details use only explicit parent qualifiers and safe rule goals", () => {
  const requirements = [
    { legalRequirementId: "req-a", qualifiers: ["hành vi có chủ đích.", "LegalRequirement: req-a sha256:abcdef", "hành vi có chủ đích."] },
    { legalRequirementId: "req-b", qualifiers: ["Unrelated qualifier."] },
  ];
  const rule = { assessmentRuleId: "rule-a", legalRequirementIds: ["req-a"], investigationGoals: ["xác định hành vi.", "Applicability logic: {}", "rule-a"] };
  assert.deepEqual(projectAssessmentRuleDetails(requirements, rule), {
    qualifiers: ["Hành vi có chủ đích."],
    investigationGoals: ["Xác định hành vi."],
  });
  assert.deepEqual(projectAssessmentRuleDetails(requirements, { ...rule, legalRequirementIds: ["req-b"] }).qualifiers, ["Unrelated qualifier."]);
  assert.deepEqual(projectAssessmentRuleDetails(requirements, { ...rule, legalRequirementIds: undefined }).qualifiers, []);
});


test("active rule headings preserve authored titles and fall back only to readable propositions", () => {
  const requirement = { legalRequirementId: "req-example", title: "Bảo vệ dữ liệu cá nhân", proposition: "Không được sử dụng dữ liệu trái pháp luật." };
  assert.equal(getActiveRuleDisplayTitle(requirement), requirement.title);
  assert.equal(getActiveRuleDisplayTitle({ ...requirement, title: "Nghị định 134 - art-7::cl-2::pt-d" }), requirement.proposition);
  assert.equal(getActiveRuleDisplayTitle({ ...requirement, title: "art-7", proposition: "LegalRequirement: req-example" }), "");
});
