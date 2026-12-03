import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The DOM globals must exist before the UI primitives are loaded.
import { click, installFetch, render, settle } from "./support/dom.ts";
import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list.tsx";
import { SourceEvidenceDetail } from "../src/features/assessment-runtime/components/organisms/source-evidence-detail.tsx";
import { setAppLocale } from "../src/lib/locale.ts";

/**
 * Figma `22 Assessment · Provenance`: the Source & evidence tab is the findings navigator beside, for the selected
 * rule, the repository source, the original legal reference and the linked evidence rows.
 */
const mock = (name: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../src/public/assets/mocks/${name}.json`, import.meta.url),
      "utf8",
    ),
  );
const ready = mock("selected-rule-audit-ready-detail");
const baseCatalog = mock("selected-rule-audit-catalog");
const ASSESSMENT_ID = ready.case.decisions[0].assessmentId as string;
const provenance = mock("selected-rule-audit-provenance");
// The library is only linked when its version is the one the assessment pinned.
provenance.pins.ruleSet.legalSourceVersion = "ver-147";

const catalog = {
  ...baseCatalog,
  rules: baseCatalog.rules.map((rule: { assessmentRuleId: string }) => ({
    ...rule,
    previousCompliance: null,
    evidenceCount: null,
    ...(rule.assessmentRuleId === "Rule-1"
      ? {
          legalRequirements: [
            {
              legalRequirementId: "LR-Rule-1",
              title: "Requirement of Rule-1",
              sources: [
                { documentId: "147/2024/NĐ-CP", locator: "art-23::cl-2::pt-b" },
              ],
            },
          ],
        }
      : {}),
  })),
};
const library = {
  versionId: "ver-147",
  version: "2024.12",
  // The active version label identifies the library in strict API payloads.
  activatedAt: "2024-12-25T00:00:00.000Z",
  documents: [
    {
      id: "doc-row-147",
      documentId: "147/2024/NĐ-CP",
      title: "Nghị định 147/2024/NĐ-CP",
      sourceUrl: "https://vanban.chinhphu.vn/147",
      sourceEffectStatus: "EFFECTIVE",
      effectiveDate: "2024-12-25",
      chunkCount: 1,
      mediaType: null,
      hasOriginal: true,
    },
  ],
};

function turn(evidenceRefs: number) {
  const base = structuredClone(ready.case.decisions[0]);
  base.decisionId = "decision-Rule-1";
  base.assessmentRuleId = "Rule-1";
  base.decision.assessmentRuleId = "Rule-1";
  base.decision.compliance = "NON_COMPLIANT";
  base.decision.references = Array.from(
    { length: evidenceRefs },
    (_, index) => ({
      type: "ASSESSMENT_EVIDENCE",
      evidenceId: `88888888-8888-4888-8888-88888888888${index}`,
    }),
  );
  return {
    kind: "DECISION",
    id: "decision:Rule-1",
    sequence: 1,
    at: "2026-10-11T10:00:00.000Z",
    decisionId: base.decisionId,
    assessmentRuleId: "Rule-1",
    concept: "Account-log retention",
    record: base,
  } as never;
}

let stub: ReturnType<typeof installFetch> | null = null;

async function mount(evidenceRefs: number) {
  stub ??= installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/rules`]: catalog,
    "GET /api/legal-library": library,
    [`GET /api/assessments/${ASSESSMENT_ID}/provenance`]: provenance,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <FindingList
        turns={[turn(evidenceRefs)]}
        renderDetail={(selected) => (
          <SourceEvidenceDetail
            turn={selected}
            repositoryLabel="acme/notice-service · selected source version"
          />
        )}
      />
    </QueryClientProvider>,
  );
  await settle();
  return view;
}

beforeEach(() => setAppLocale("en"));
afterEach(() => {
  stub?.restore();
  stub = null;
  setAppLocale("en");
});

const detailOf = (root: HTMLElement) =>
  root.querySelector('[data-slot="source-evidence-detail"]')!;

describe("Figma 22 Source & evidence", () => {
  it("shows the repository source, legal reference and one row per linked evidence beside the navigator", async () => {
    const root = await mount(2);
    assert.ok(root.querySelector("ul button"), "rule navigator");
    assert.equal(
      root.querySelector('[data-slot="finding-detail-panel"]'),
      null,
      "the finding result detail is replaced, not stacked",
    );
    const text = detailOf(root).textContent ?? "";
    assert.match(text, /Source & evidence/);
    assert.match(text, /Trace the selected finding to its source material\./);
    assert.match(text, /Repository source/);
    assert.match(text, /acme\/notice-service · selected source version/);
    assert.match(text, /Original legal reference/);
    assert.match(text, /Nghị định 147\/2024\/NĐ-CP · Điều 23, Khoản 2, Điểm b/);
    assert.match(text, /Linked evidence \(2\)/);
    const rows = detailOf(root).querySelectorAll(
      '[data-slot="evidence-reference-row"]',
    );
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent ?? "", /^E1 · /);
    assert.match(rows[1].textContent ?? "", /^E2 · /);
    assert.match(rows[0].textContent ?? "", /Open ›/);
    const legal = [...detailOf(root).querySelectorAll("a")].find((link) =>
      /Open legal source/.test(link.textContent ?? ""),
    );
    assert.equal(legal?.getAttribute("href"), "/laws/doc-row-147");
  });

  it("opens the evidence relationship view on request and says so when nothing is linked", async () => {
    const root = await mount(2);
    const detail = detailOf(root);
    const view = [...detail.querySelectorAll("button")].find((button) =>
      /View evidence detail/.test(button.textContent ?? ""),
    )!;
    assert.equal(view.getAttribute("aria-expanded"), "false");
    click(view);
    assert.equal(view.getAttribute("aria-expanded"), "true");

    stub?.restore();
    stub = null;
    const empty = await mount(0);
    assert.match(detailOf(empty).textContent ?? "", /Linked evidence \(0\)/);
    assert.match(
      detailOf(empty).textContent ?? "",
      /No repository evidence is linked to this result\./,
    );
  });
});
