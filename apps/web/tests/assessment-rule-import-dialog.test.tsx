import assert from "node:assert/strict";
import { test } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS,
} from "@lcsp/contracts/legal-rule-catalog";
import { setAppLocale } from "../src/lib/locale.ts";
import { AssessmentRuleImportPanel } from "../src/features/admin/components/organisms/assessment-rule-import-panel.tsx";
import {
  ASSESSMENT_RULE_IMPORT_FILE_ISSUES,
  ASSESSMENT_RULE_IMPORT_MAX_FILES,
} from "../src/features/admin/config/legal-rule-catalog.config.ts";
import { parseAssessmentRuleImportDocument } from "../src/features/admin/schemas/assessment-rule-import-form.schema.ts";
import { byText, click, installFetch, render, settle } from "./support/dom.ts";

setAppLocale("en");

const CATALOG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SOURCE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const RULE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REVISION = 7;
const target = { catalogId: CATALOG, catalogRevision: REVISION };

const document_ = (override: Record<string, unknown> = {}) => ({
  schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  catalogVersionId: CATALOG,
  expectedCatalogRevision: REVISION,
  legalSourceVersionId: SOURCE,
  dryRun: true,
  items: [],
  excludedItems: [
    {
      ruleId: RULE,
      reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.CONTEXT_ONLY,
      reason: "Định nghĩa, không đặt nghĩa vụ.",
    },
  ],
  ...override,
});
const result = (dryRun: boolean) => ({
  catalogVersionId: CATALOG,
  catalogRevision: REVISION,
  legalSourceVersionId: SOURCE,
  dryRun,
  imported: [],
  excludedItems: document_().excludedItems,
});
const importRoute = `POST /api/admin/legal-rule-catalog/${CATALOG}/assessment-rules/import`;

test("parser accepts a v1 document for the selected catalog and revision", () => {
  const parsed = parseAssessmentRuleImportDocument(
    { name: "a.json", text: JSON.stringify(document_()) },
    target,
  );
  assert.equal(parsed.ok, true);
});

test("parser names why a file cannot be sent", () => {
  const issue = (text: string) => {
    const parsed = parseAssessmentRuleImportDocument(
      { name: "a.json", text },
      target,
    );
    return parsed.ok ? null : parsed.issue;
  };
  assert.equal(
    issue("{not json"),
    ASSESSMENT_RULE_IMPORT_FILE_ISSUES.INVALID_JSON,
  );
  assert.equal(
    issue(JSON.stringify({ schemaVersion: 1 })),
    ASSESSMENT_RULE_IMPORT_FILE_ISSUES.INVALID_DOCUMENT,
  );
  assert.equal(
    issue(JSON.stringify(document_({ legalRuleVersion: "x" }))),
    ASSESSMENT_RULE_IMPORT_FILE_ISSUES.INVALID_DOCUMENT,
  );
  assert.equal(
    issue(
      JSON.stringify(
        document_({ catalogVersionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" }),
      ),
    ),
    ASSESSMENT_RULE_IMPORT_FILE_ISSUES.WRONG_CATALOG,
  );
  assert.equal(
    issue(JSON.stringify(document_({ expectedCatalogRevision: REVISION + 1 }))),
    ASSESSMENT_RULE_IMPORT_FILE_ISSUES.STALE_REVISION,
  );
  assert.ok(ASSESSMENT_RULE_IMPORT_MAX_FILES >= 18);
});

/** Hand a file list to the dialog's file input exactly as the browser would. */
async function chooseFiles(files: Array<{ name: string; text: string }>) {
  const input = document.querySelector<HTMLInputElement>(
    "#assessment-rule-import-files",
  );
  assert.ok(input, "file input is rendered");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: files.map((file) => ({
      name: file.name,
      text: async () => file.text,
    })),
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

function renderDialog() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <AssessmentRuleImportPanel
        catalogId={CATALOG}
        catalogRevision={REVISION}
        onClose={() => undefined}
      />
    </QueryClientProvider>,
  );
}

test("a clean dry run unlocks the import, which then sends the same document for real", async () => {
  const fetchStub = installFetch({
    [importRoute]: result(true),
  });
  try {
    renderDialog();
    await settle();
    const importButton = () =>
      byText<HTMLButtonElement>(document.body, "button", "Import");
    assert.equal(importButton()?.disabled, true, "import starts locked");
    await chooseFiles([
      { name: "one.import.json", text: JSON.stringify(document_()) },
    ]);
    assert.match(document.body.textContent ?? "", /one\.import\.json/);
    assert.match(document.body.textContent ?? "", /Ready to check/);
    assert.equal(importButton()?.disabled, true, "still locked before a check");

    click(byText(document.body, "button", "Check (dry run)"));
    await settle();
    assert.equal(fetchStub.calls.length, 1);
    assert.equal(JSON.parse(fetchStub.calls[0].body ?? "{}").dryRun, true);
    assert.match(document.body.textContent ?? "", /Check passed/);
    assert.equal(
      importButton()?.disabled,
      false,
      "unlocked after a clean check",
    );

    fetchStub.restore();
    const importStub = installFetch({ [importRoute]: result(false) });
    try {
      click(importButton());
      await settle();
      assert.equal(importStub.calls.length, 1);
      assert.equal(JSON.parse(importStub.calls[0].body ?? "{}").dryRun, false);
      assert.match(
        document.body.textContent ?? "",
        /2 · Import prepared resultsPrepared/,
      );
    } finally {
      importStub.restore();
    }
  } finally {
    fetchStub.restore();
  }
});

test("a file for another catalog is refused locally and nothing is sent", async () => {
  const fetchStub = installFetch({ [importRoute]: result(true) });
  try {
    renderDialog();
    await settle();
    await chooseFiles([
      {
        name: "other.import.json",
        text: JSON.stringify(
          document_({
            catalogVersionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          }),
        ),
      },
    ]);
    assert.match(
      document.body.textContent ?? "",
      /Targets a different catalog/,
    );
    const check = byText<HTMLButtonElement>(
      document.body,
      "button",
      "Check (dry run)",
    );
    assert.equal(check?.disabled, true);
    click(check);
    await settle();
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

test("choosing self-attestation sends default attestation with the check without a reason field and invalidates an earlier check", async () => {
  const fetchStub = installFetch({ [importRoute]: result(true) });
  try {
    renderDialog();
    await settle();
    await chooseFiles([
      { name: "one.import.json", text: JSON.stringify(document_()) },
    ]);
    const attest = document.querySelector<HTMLElement>(
      "#assessment-rule-import-self-attest",
    );
    assert.ok(attest, "self-attestation checkbox is rendered");
    click(attest);
    await settle();

    assert.equal(
      document.querySelector("#assessment-rule-import-self-attest-reason"),
      null,
      "reason field is hidden",
    );

    click(byText(document.body, "button", "Check (dry run)"));
    await settle();
    assert.equal(fetchStub.calls.length, 1);
    assert.deepEqual(JSON.parse(fetchStub.calls[0].body ?? "{}").selfAttestation, {
      confirmsSelfAttestation: true,
      reason: "Admin self-attested via rule import dialog",
    });
    const importButton = () =>
      byText<HTMLButtonElement>(document.body, "button", "Import");
    assert.equal(importButton()?.disabled, false, "unlocked after a clean check");

    // Changing the attestation changes what would be written, so the check no longer applies.
    click(attest);
    await settle();
    assert.equal(importButton()?.disabled, true, "re-check required");
  } finally {
    fetchStub.restore();
  }
});

test("a dry run reports portable entries the selected catalog could not match, by reason", async () => {
  const fetchStub = installFetch({
    [importRoute]: {
      ...result(true),
      unmatched: [
        {
          legalRuleId: "src-a",
          excluded: false,
          reason: "SOURCE_TEXT_CHANGED",
        },
        { legalRuleId: "src-b", excluded: true, reason: "NOT_IN_CATALOG" },
        { legalRuleId: "src-c", excluded: false, reason: "NOT_IN_CATALOG" },
      ],
    },
  });
  try {
    renderDialog();
    await settle();
    await chooseFiles([
      { name: "one.import.json", text: JSON.stringify(document_()) },
    ]);
    click(byText(document.body, "button", "Check (dry run)"));
    await settle();
    const text = document.body.textContent ?? "";
    assert.match(
      text,
      /Skipped, not found with identical text in this catalog: 3/,
    );
    assert.match(text, /not added to the catalog: 2/);
    assert.match(text, /legal text differs: 1/);
    assert.doesNotMatch(text, /cannot tell rules apart/);
  } finally {
    fetchStub.restore();
  }
});

test("after a clean check, Check button stays disabled, checkToken is forwarded to import, and multi-file import invalidates catalog queries once", async () => {
  const token1 = "tok-file-1.sig";
  const token2 = "tok-file-2.sig";
  let importCount = 0;
  const originalFetch = globalThis.fetch;
  const calls: Array<{ url: string; method: string; body: string | null }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url, method, body });
    if (`${method} ${url.split("?")[0]}` === importRoute) {
      const parsedBody = JSON.parse(body ?? "{}");
      if (parsedBody.dryRun === true) {
        importCount += 1;
        return Response.json({
          ok: true,
          data: {
            ...result(true),
            checkToken: importCount === 1 ? token1 : token2,
          },
        });
      }
      return Response.json({ ok: true, data: result(false) });
    }
    return Response.json(
      { ok: false, problem: { code: "NOT_STUBBED", status: 404 } },
      { status: 404 },
    );
  }) as typeof fetch;

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let invalidations = 0;
  const originalInvalidate = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((...args: Parameters<typeof originalInvalidate>) => {
    invalidations += 1;
    return originalInvalidate(...args);
  }) as typeof client.invalidateQueries;

  try {
    render(
      <QueryClientProvider client={client}>
        <AssessmentRuleImportPanel
          catalogId={CATALOG}
          catalogRevision={REVISION}
          onClose={() => undefined}
        />
      </QueryClientProvider>,
    );
    await settle();
    await chooseFiles([
      {
        name: "one.import.json",
        text: JSON.stringify(document_()),
      },
      {
        name: "two.import.json",
        text: JSON.stringify(
          document_({
            excludedItems: [
              {
                ruleId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                reasonCode: ASSESSMENT_RULE_IMPORT_EXCLUSION_REASONS.OUT_OF_SCOPE,
                reason: "Ngoài phạm vi.",
              },
            ],
          }),
        ),
      },
    ]);

    const checkButton = () =>
      byText<HTMLButtonElement>(document.body, "button", "Check (dry run)");
    click(checkButton());
    await settle();

    // Once Check succeeds without any input changes, Check must be disabled and form submit must not repeat it.
    assert.equal(
      checkButton()?.disabled,
      true,
      "Check button should be disabled after a clean check until inputs change",
    );
    const formEl = document.querySelector("form");
    assert.ok(formEl);
    await act(async () => {
      formEl.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
    });
    await settle();
    const dryRunCalls = calls.filter(
      (c) => JSON.parse(c.body ?? "{}").dryRun === true,
    );
    assert.equal(dryRunCalls.length, 2, "dryRun check must not repeat after passing");

    // Clicking Import sends the issued checkTokens and invalidates catalog queries once after the batch.
    click(byText<HTMLButtonElement>(document.body, "button", "Import"));
    await settle();

    const writeCalls = calls.filter(
      (c) => JSON.parse(c.body ?? "{}").dryRun === false,
    );
    assert.equal(writeCalls.length, 2);
    assert.equal(JSON.parse(writeCalls[0].body ?? "{}").checkToken, token1);
    assert.equal(JSON.parse(writeCalls[1].body ?? "{}").checkToken, token2);
    assert.equal(
      invalidations,
      1,
      "multi-file import should invalidate catalog queries once at the end, not per file",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("enabling self-attestation after a clean check preserves the check result and clicking Import keeps outcomes visible until settled", async () => {
  const token = "tok-clean.sig";
  const writeResolver: { resolve: ((value: Response) => void) | null } = {
    resolve: null,
  };
  const originalFetch = globalThis.fetch;
  const calls: Array<{ method: string; body: string | null }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ method, body });
    if (`${method} ${url.split("?")[0]}` === importRoute) {
      const parsedBody = JSON.parse(body ?? "{}");
      if (parsedBody.dryRun === true) {
        return Response.json({
          ok: true,
          data: {
            ...result(true),
            checkToken: token,
          },
        });
      }
      return new Promise<Response>((resolve) => {
        writeResolver.resolve = resolve;
      });
    }
    return Response.json(
      { ok: false, problem: { code: "NOT_STUBBED", status: 404 } },
      { status: 404 },
    );
  }) as typeof fetch;

  try {
    renderDialog();
    await settle();
    await chooseFiles([
      { name: "one.import.json", text: JSON.stringify(document_()) },
    ]);

    const checkButton = () =>
      byText<HTMLButtonElement>(document.body, "button", "Check (dry run)");
    const importButton = () =>
      byText<HTMLButtonElement>(document.body, "button", "Import");

    click(checkButton());
    await settle();
    assert.match(document.body.textContent ?? "", /Check passed/);
    assert.match(document.body.textContent ?? "", /Would record: 0/);
    assert.equal(importButton()?.disabled, false);

    // Ticking self-attestation after a passing check (false -> true -> false) must preserve the check and avoid re-checking.
    const attest = document.querySelector<HTMLElement>(
      "#assessment-rule-import-self-attest",
    );
    assert.ok(attest);
    click(attest);
    await settle();
    assert.equal(checkButton()?.disabled, true, "Check remains unnecessary");
    assert.equal(importButton()?.disabled, false, "Import stays unlocked");
    assert.match(document.body.textContent ?? "", /Check passed/);

    click(attest);
    await settle();
    assert.equal(checkButton()?.disabled, true, "Check stays disabled when returning to false");
    assert.equal(importButton()?.disabled, false, "Import stays unlocked when returning to false");

    // Clicking Import twice synchronously while in-flight must fire once and preserve dry-run outcomes.
    const activeImportBtn = importButton();
    assert.ok(activeImportBtn);
    click(activeImportBtn);
    click(activeImportBtn);
    await settle();
    assert.doesNotMatch(
      document.body.textContent ?? "",
      /Ready to check/,
      "in-flight Import must not wipe verified dry-run outcomes",
    );
    assert.ok(writeResolver.resolve);
    writeResolver.resolve(Response.json({ ok: true, data: result(false) }));
    await settle();

    const writeCalls = calls.filter(
      (c) => JSON.parse(c.body ?? "{}").dryRun === false,
    );
    assert.equal(writeCalls.length, 1);
    assert.equal(JSON.parse(writeCalls[0].body ?? "{}").checkToken, token);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
