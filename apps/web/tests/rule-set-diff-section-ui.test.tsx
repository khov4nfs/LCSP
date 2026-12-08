import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
// The DOM globals must exist before the UI primitives are loaded, so this import stays first.
import { click, render, settle } from "./support/dom.ts";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ARTIFACT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import {
  RULE_SET_DIFF_CHANGE_KINDS as K,
  type ComplianceRuleSetHistory,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import { setAppLocale } from "../src/lib/locale.ts";
import { resolveAppMessage } from "../src/lib/i18n.ts";
import { RuleSetDiffSection } from "../src/features/admin/components/organisms/rule-set-diff-section.tsx";
import { ComplianceRuleSetHistoryTable } from "../src/features/admin/components/organisms/compliance-rule-set-history-table.tsx";
import {
  buildRuleSetResultHref,
  isRuleSetComparisonRequested,
} from "../src/features/admin/utils/rule-set-diff-state.ts";

setAppLocale("en");

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const RULE_SET = uuid(2);
const diffUrl = `/api/admin/compliance-rule-sets/${RULE_SET}/diff`;

const diff: RuleSetDiff = {
  baseRuleSetVersionId: uuid(1),
  candidateRuleSetVersionId: RULE_SET,
  added: 1,
  removed: 0,
  changed: 0,
  unchanged: 0,
  overlap: 0,
  entries: [
    {
      assessmentRuleId: `src-${"a".repeat(64)}:check-consent`,
      concept: "Added concept",
      kind: K.ADDED,
      baseDigest: null,
      candidateDigest: "a".repeat(64),
    },
  ],
};

const clients: QueryClient[] = [];
function newClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  return client;
}

/** Records every fetched URL and answers the diff route with the supplied response. */
function stubFetch(respond: () => Response) {
  const original = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return respond();
  }) as typeof fetch;
  return { urls, restore: () => void (globalThis.fetch = original) };
}

let restoreFetch: (() => void) | null = null;
afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
  for (const client of clients.splice(0)) client.clear();
});

function renderSection(active: boolean) {
  return render(
    <QueryClientProvider client={newClient()}>
      <RuleSetDiffSection ruleSetVersionId={RULE_SET} active={active} />
    </QueryClientProvider>,
  );
}

describe("RuleSetDiffSection", () => {
  it("makes no request while its tab is inactive", async () => {
    const stub = stubFetch(() => Response.json({ ok: true, data: diff }));
    restoreFetch = stub.restore;
    const el = renderSection(false);
    await settle();

    assert.equal(stub.urls.length, 0);
    assert.equal(el.querySelector('[data-testid="rule-set-diff-panel"]'), null);
  });

  it("shows the loading copy while the comparison is in flight", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (() =>
      new Promise<Response>(() => undefined)) as typeof fetch;
    restoreFetch = () => void (globalThis.fetch = original);
    const el = renderSection(true);
    await settle();
    assert.ok(
      (el.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.loading"),
      ),
    );
  });

  it("loads the change rows when the comparison tab is active", async () => {
    const stub = stubFetch(() => Response.json({ ok: true, data: diff }));
    restoreFetch = stub.restore;
    const el = renderSection(true);
    await settle();

    assert.deepEqual(stub.urls, [diffUrl]);
    assert.ok(el.querySelector('[data-testid="rule-set-diff-panel"]'));
    assert.match(el.textContent ?? "", /Added concept/);
    assert.doesNotMatch(el.textContent ?? "", /src-[a-f0-9]{64}:check-consent/);
    assert.ok(!el.querySelector('[data-testid="diff-zero-overlap"]'));
  });

  it("shows the error copy when the comparison cannot be loaded", async () => {
    const stub = stubFetch(() =>
      Response.json(
        { ok: false, problem: { code: "RULE_SET_NOT_FOUND", status: 404 } },
        { status: 404 },
      ),
    );
    restoreFetch = stub.restore;
    const el = renderSection(true);
    await settle();

    assert.ok(
      (el.textContent ?? "").includes(
        resolveAppMessage("pages.complianceRuleSets.diff.error"),
      ),
    );
    assert.equal(el.querySelector('[data-testid="rule-set-diff-panel"]'), null);
  });

  it("retries a failed comparison without changing tabs", async () => {
    let fail = true;
    const stub = stubFetch(() =>
      fail
        ? Response.json(
            {
              ok: false,
              problem: { code: "UPSTREAM_UNAVAILABLE", status: 503 },
            },
            { status: 503 },
          )
        : Response.json({ ok: true, data: diff }),
    );
    restoreFetch = stub.restore;
    const el = renderSection(true);
    await settle();
    const retry = el.querySelector("button");
    assert.ok(retry);
    fail = false;
    click(retry);
    await settle();
    assert.deepEqual(stub.urls, [diffUrl, diffUrl]);
    assert.match(el.textContent ?? "", /Added concept/);
  });
});

describe("ComplianceRuleSetHistoryTable result navigation", () => {
  it("offers exactly one inspection link per version across lifecycle states", () => {
    const states = [
      ARTIFACT_LIFECYCLE_STATES.ACTIVE,
      ARTIFACT_LIFECYCLE_STATES.SUPERSEDED,
      ARTIFACT_LIFECYCLE_STATES.BUILDING,
      ARTIFACT_LIFECYCLE_STATES.INVALID,
    ];
    const ruleSets: ComplianceRuleSetHistory["ruleSets"] = states.map(
      (lifecycleState, index) => ({
        ruleSetVersionId: uuid(20 + index),
        version: `RS-${index + 1}`,
        legalSourceVersionId: uuid(9),
        legalSourceVersion: "2026.11",
        ruleSetDigest: String(index).repeat(64),
        lifecycleState,
        activatedAt: null,
        supersededAt: null,
        createdAt: "2026-11-24T00:00:00.000Z",
        legalRequirementCount: 1,
        assessmentRuleCount: 2,
      }),
    );
    const el = render(<ComplianceRuleSetHistoryTable ruleSets={ruleSets} />);

    // Each version opens the same page for groups and any available comparison.
    const links = [...el.querySelectorAll<HTMLAnchorElement>("tbody a")];
    const viewLabel = resolveAppMessage("pages.complianceRuleSets.viewResult");
    assert.deepEqual(
      links.map((link) => [
        link.getAttribute("aria-label"),
        link.getAttribute("href"),
      ]),
      ruleSets.map(({ ruleSetVersionId }) => [
        viewLabel,
        `/admin/compliance-rule-sets/${ruleSetVersionId}`,
      ]),
    );
  });
});

describe("Rule Set comparison addressing", () => {
  it("opens only for the exact compare flag", () => {
    const params = (query: string) => new URLSearchParams(query);
    assert.equal(isRuleSetComparisonRequested(params("compare=1")), true);
    assert.equal(isRuleSetComparisonRequested(params("compare=0")), false);
    assert.equal(isRuleSetComparisonRequested(params("")), false);
    assert.equal(isRuleSetComparisonRequested(null), false);
  });

  it("builds the result href with the compare flag only when asked", () => {
    assert.equal(
      buildRuleSetResultHref("a b"),
      "/admin/compliance-rule-sets/a%20b",
    );
    assert.equal(
      buildRuleSetResultHref("a b", { compare: true }),
      "/admin/compliance-rule-sets/a%20b?compare=1",
    );
  });
});
