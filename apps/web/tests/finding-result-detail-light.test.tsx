import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import React, { act } from "react";
import { RULE_DECISION_APPLICABILITIES } from "@lcsp/contracts/assessment";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// The DOM globals must exist before the UI primitives (base-ui select) are loaded.
import { byText, click, installFetch, render, settle } from "./support/dom.ts";
import { FindingList } from "../src/features/assessment-runtime/components/organisms/finding-list.tsx";
import { setAppLocale } from "../src/lib/locale.ts";

/**
 * LCSP-426 P6.B/C: Figma `78 Selected-Rule Audit · Result Detail`. The findings master-detail shows, per row, the rule
 * name, its legal reference (taken from the rule catalog), the evidence count and the outcome; the detail on the right
 * (`FindingDetailPanel`) shows the outcome, applicability, conclusion, a three-step trace and the evidence / legal source
 * actions. Behavior only: text, roles, order, selection state.
 */
const ready = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-ready-detail.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const baseCatalog = JSON.parse(
  readFileSync(
    new URL(
      "../src/public/assets/mocks/selected-rule-audit-catalog.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const ASSESSMENT_ID = ready.case.decisions[0].assessmentId as string;

/** Rule-1 has a verified pinned citation; Rule-2 has only a legal reference. */
const PINNED_DOCUMENT_ROW = "22222222-2222-4222-8222-222222222222";
const REFERENCE_1 = "147/2024/NĐ-CP · Điều 23, Khoản 2, Điểm b";
const REFERENCE_2 = "200/2024/NĐ-CP · Điều 5";
const catalog = {
  ...baseCatalog,
  rules: baseCatalog.rules.map((rule: { assessmentRuleId: string }) => {
    const sources = {
      "Rule-1": {
        documentId: "147/2024/NĐ-CP",
        locator: "art-23::cl-2::pt-b",
        documentRowId: PINNED_DOCUMENT_ROW,
        legalSourceVersionId: "55555555-5555-4555-8555-555555555555",
        contentSha256: "fixture-digest",
        provenanceVerified: true,
        rawContent: "Pinned point text",
      },
      "Rule-2": { documentId: "200/2024/NĐ-CP", locator: "art-5" },
    };
    const source = sources[rule.assessmentRuleId as keyof typeof sources];
    return {
      ...rule,
      previousCompliance: null,
      evidenceCount: null,
      ...(source
        ? {
            legalRequirements: [
              {
                legalRequirementId: `LR-${rule.assessmentRuleId}`,
                title: `Requirement of ${rule.assessmentRuleId}`,
                sources: [source],
              },
            ],
          }
        : {}),
    };
  }),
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

const provenance = {
  ...JSON.parse(
    readFileSync(
      new URL(
        "../src/public/assets/mocks/selected-rule-audit-provenance.json",
        import.meta.url,
      ),
      "utf8",
    ),
  ),
};
// The library is only linked when its version is the one the assessment pinned.
provenance.pins.ruleSet.legalSourceVersion = "ver-147";

function turn(
  assessmentRuleId: string,
  concept: string | null,
  compliance: "COMPLIANT" | "NON_COMPLIANT" | null,
  evidenceRefs: number,
) {
  const base = structuredClone(ready.case.decisions[0]);
  base.decisionId = `decision-${assessmentRuleId}`;
  base.assessmentRuleId = assessmentRuleId;
  base.decision.assessmentRuleId = assessmentRuleId;
  base.decision.compliance = compliance;
  // A ruled-out applicability condition has no compliance result to display.
  if (compliance === null) {
    base.decision.applicability = RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
  }
  base.decision.references = Array.from(
    { length: evidenceRefs },
    (_, index) => ({
      type: "ASSESSMENT_EVIDENCE",
      evidenceId: `88888888-8888-4888-8888-88888888888${index}`,
    }),
  );
  return {
    kind: "DECISION",
    id: `decision:${assessmentRuleId}`,
    sequence: 1,
    at: "2026-10-11T10:00:00.000Z",
    decisionId: base.decisionId,
    assessmentRuleId,
    concept,
    record: base,
  } as never;
}

let stub: ReturnType<typeof installFetch> | null = null;

/** Renders the findings with the rule catalog and the legal library answered; every other query fails quietly. */
async function mount(turns: never[], findingCatalog = catalog) {
  stub ??= installFetch({
    [`GET /api/assessments/${ASSESSMENT_ID}/rules`]: findingCatalog,
    "GET /api/legal-library": library,
    [`GET /api/assessments/${ASSESSMENT_ID}/provenance`]: provenance,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <FindingList turns={turns} />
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

const rows = (root: HTMLElement) => [...root.querySelectorAll("ul button")];
const detailOf = (root: HTMLElement) =>
  root.querySelector('[data-slot="finding-detail-panel"]')!;
const typeInto = (input: HTMLInputElement, value: string) =>
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("Figma 78 findings navigator", () => {
  it("groups rule results for the same provision and keeps another point separate", async () => {
    const first = catalog.rules.find((rule: { assessmentRuleId: string }) => rule.assessmentRuleId === "Rule-1")!;
    const source = first.legalRequirements[0]!.sources[0]!;
    const sharedCatalog = {
      ...catalog,
      // Two rules share point b. A third rule cites point c of the same clause.
      rules: catalog.rules.map((rule: typeof first) => {
        if (rule.assessmentRuleId === "Rule-2") {
          return { ...rule, legalRequirements: first.legalRequirements };
        }
        if (rule.assessmentRuleId !== "Rule-3") return rule;
        return {
          ...rule,
          legalRequirements: [{
            ...first.legalRequirements[0],
            sources: [{ ...source, locator: "art-23::cl-2::pt-c" }],
          }],
        };
      }),
    };
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 1),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
      turn("Rule-3", "Another provision", "COMPLIANT", 0),
    ], sharedCatalog);
    assert.equal(rows(root).length, 2);
    assert.match(rows(root)[0]?.textContent ?? "", /(?:Điểm|Point) b/i);
    assert.equal(root.querySelectorAll('[data-slot="finding-detail-panel"]').length, 2);
    assert.ok(root.querySelector('[data-slot="finding-detail-panel"][data-rule-id="Rule-2"]'));
    click(rows(root)[1]!);
    assert.equal(root.querySelectorAll('[data-slot="finding-detail-panel"]').length, 1);
    assert.ok(root.querySelector('[data-slot="finding-detail-panel"][data-rule-id="Rule-3"]'));
  });

  it("names each row by its rule concept (falling back to a neutral title, never the rule id) and shows the outcome beside it", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", null, "COMPLIANT", 3),
    ]);
    const [first, second] = rows(root);
    assert.match(first.textContent ?? "", /Account-log retention/);
    assert.doesNotMatch(first.textContent ?? "", /Rule-1/);
    assert.match(first.textContent ?? "", /Non-compliant/);
    assert.match(second.textContent ?? "", /Related legal requirement/);
    assert.doesNotMatch(second.textContent ?? "", /Rule-2/);
    assert.equal(
      second.querySelector('[data-component="StatusBadge"]')?.textContent,
      "Compliant",
    );
    assert.equal(
      first
        .querySelector('[data-component="StatusBadge"]')
        ?.getAttribute("data-tone"),
      "danger",
    );
    assert.equal(
      second
        .querySelector('[data-component="StatusBadge"]')
        ?.getAttribute("data-tone"),
      "success",
    );
  });

  it("shows the legal reference from the rule catalog, not the rationale, plus the evidence count", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
      turn("Rule-9", "Unlisted rule", "COMPLIANT", 0),
    ]);
    const [first, second, third] = rows(root);
    assert.ok((first.textContent ?? "").includes(REFERENCE_1));
    assert.ok((second.textContent ?? "").includes(REFERENCE_2));
    // The decision rationale is the finding's reasoning; it must never stand in for the legal reference.
    const rationale = ready.case.decisions[0].decision.rationale as string;
    assert.ok(rationale.length > 0);
    for (const row of [first, second, third])
      assert.ok(!(row.textContent ?? "").includes(rationale));
    // A rule the catalog does not list has no reference line at all.
    assert.doesNotMatch(third.textContent ?? "", /NĐ-CP/);
    assert.match(first.textContent ?? "", /2 items/);
    assert.match(second.textContent ?? "", /1 item(?!s)/);
    assert.match(third.textContent ?? "", /Missing evidence/);
  });

  it("lists completed rules under a titled navigator with search, an outcome filter and a count footer", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    assert.ok(byText(root, "h2", /Provisions with results/));
    assert.match(root.textContent ?? "", /Filter by provision, rule or outcome\./);
    const search = root.querySelector<HTMLInputElement>(
      'input[aria-label="Search findings…"]',
    );
    assert.ok(search, "search input is labelled");
    assert.equal(search.placeholder, "Search findings…");
    const outcome = root.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Filter by result"]',
    );
    assert.ok(outcome, "outcome select is labelled");
    assert.match(outcome.textContent ?? "", /All outcomes/);
    // The footer is always present, also when nothing is hidden.
    assert.equal(
      root.querySelector('[data-slot="finding-list-count"]')?.textContent,
      "Showing 2 of 2 findings",
    );
  });

  it("includes accepted non-applicable findings in the result count", async () => {
    const notApplicable = turn("Rule-3", "Not relevant", "COMPLIANT", 0) as {
      record: { decision: { applicability: string } };
    };
    notApplicable.record.decision.applicability =
      RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE;
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
      notApplicable as never,
    ]);
    assert.equal(rows(root).length, 3);
    assert.match(rows(root)[2]?.textContent ?? "", /Not applicable/i);
    assert.match(root.textContent ?? "", /Showing 3 of 3 findings/);
    setAppLocale("vi");
    const vi = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      notApplicable as never,
    ]);
    assert.match(vi.textContent ?? "", /Hiển thị 2 trên 2 kết luận/);
  });

  it("search narrows the list by rule name or catalog legal reference and the footer follows", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    const search = root.querySelector<HTMLInputElement>(
      'input[aria-label="Search findings…"]',
    )!;
    const footer = () =>
      root.querySelector('[data-slot="finding-list-count"]')?.textContent;
    typeInto(search, "privacy");
    await settle();
    assert.equal(rows(root).length, 1);
    assert.match(rows(root)[0]!.textContent ?? "", /Privacy notice/);
    assert.equal(footer(), "Showing 1 of 2 findings");
    // The reference comes from the catalog, so searching for it finds the rule behind it.
    typeInto(search, "147/2024");
    await settle();
    assert.equal(rows(root).length, 1);
    assert.match(rows(root)[0]!.textContent ?? "", /Account-log retention/);
    typeInto(search, "no-such-finding");
    await settle();
    assert.equal(rows(root).length, 0);
    assert.equal(footer(), "Showing 0 of 2 findings");
    typeInto(search, "");
    await settle();
    assert.equal(rows(root).length, 2);
  });

  it("the outcome filter lists only outcomes present and narrows the rows to the chosen one", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    const outcome = root.querySelector<HTMLElement>(
      '[role="combobox"][aria-label="Filter by result"]',
    )!;
    act(() => {
      outcome.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      outcome.click();
    });
    await settle();
    const options = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].map((node) => node.textContent?.trim());
    assert.deepEqual(options, ["All outcomes", "Non-compliant", "Compliant"]);
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((node) => node.textContent?.trim() === "Non-compliant")!;
    act(() => option.click());
    await settle();
    assert.equal(rows(root).length, 1);
    assert.match(rows(root)[0]!.textContent ?? "", /Account-log retention/);
    assert.equal(
      root.querySelector('[data-slot="finding-list-count"]')?.textContent,
      "Showing 1 of 2 findings",
    );
  });

  it("selecting another row moves the detail to that rule and keeps one selected row", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    assert.equal(rows(root)[0]!.getAttribute("aria-current"), "true");
    assert.equal(
      detailOf(root).getAttribute("data-decision-id"),
      "decision-Rule-1",
    );
    click(rows(root)[1]!);
    assert.equal(rows(root)[1]!.getAttribute("aria-current"), "true");
    assert.equal(rows(root)[0]!.getAttribute("aria-current"), null);
    assert.equal(
      detailOf(root).getAttribute("data-decision-id"),
      "decision-Rule-2",
    );
  });
});

describe("Figma 78 result detail", () => {
  it("shows a recorded not-applicable result consistently in the list and detail", async () => {
    const root = await mount([turn("Rule-1", "Age suitability", null, 1)]);
    const detail = detailOf(root);
    assert.match(rows(root)[0]?.textContent ?? "", /Not applicable/);
    assert.equal(
      detail.querySelector('[data-slot="compliance-outcome-badge"]')?.textContent,
      "Not applicable",
    );
    assert.match(
      detail.querySelector('[data-slot="applicability-summary"]')?.textContent ?? "",
      /Not applicable · 1 linked evidence item/,
    );
    assert.match(
      detail.querySelector('[data-slot="finding-conclusion"]')?.textContent ?? "",
      /This rule does not apply/,
    );
  });

  it("states the outcome with the Light status badge and keeps applicability distinct from compliance", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
    ]);
    const detail = detailOf(root);
    const outcome = detail.querySelector(
      '[data-slot="compliance-outcome-badge"]',
    )!;
    assert.match(outcome.textContent ?? "", /Non-compliant/);
    assert.equal(outcome.getAttribute("data-tone"), "danger");
    // Applicability is its own statement, separate from the compliance outcome.
    assert.match(
      detail.querySelector('[data-slot="applicability-summary"]')
        ?.textContent ?? "",
      /Applicable · 2 linked evidence items/,
    );
    assert.match(
      detail.querySelector('[data-slot="finding-conclusion"]')?.textContent ??
        "",
      /\S/,
    );
  });

  it("reports a single linked evidence item in the singular and a compliant outcome with the success tone", async () => {
    const root = await mount([
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    const detail = detailOf(root);
    assert.match(
      detail.querySelector('[data-slot="applicability-summary"]')
        ?.textContent ?? "",
      /Applicable · 1 linked evidence item(?!s)/,
    );
    assert.equal(
      detail
        .querySelector('[data-slot="compliance-outcome-badge"]')
        ?.getAttribute("data-tone"),
      "success",
    );
  });

  it("says so when no evidence is linked instead of showing an empty list", async () => {
    const root = await mount([
      turn("Rule-2", "Privacy notice", "COMPLIANT", 0),
    ]);
    const detail = detailOf(root);
    assert.match(
      detail.querySelector('[data-slot="applicability-summary"]')
        ?.textContent ?? "",
      /Applicable · no linked evidence/,
    );
    assert.match(
      detail.textContent ?? "",
      /No repository evidence is linked to this result\./,
    );
    assert.equal(
      detail.querySelectorAll('[data-slot="evidence-link-card"]').length,
      0,
    );
  });

  it("lays the trace out as the three numbered Figma steps", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
    ]);
    const steps = [...detailOf(root).querySelectorAll("ol > li")].map(
      (li) => li.querySelector("h4")?.textContent ?? "",
    );
    assert.deepEqual(steps, [
      "1Original legal requirement",
      "2Why this rule applies",
      "3Linked repository evidence",
    ]);
  });

  it("keeps the evidence reachable: cards are buttons and View evidence toggles the relationship viewer", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
    ]);
    const detail = detailOf(root);
    const cards = [
      ...detail.querySelectorAll<HTMLElement>(
        '[data-slot="evidence-link-card"]',
      ),
    ];
    assert.equal(cards.length, 2);
    for (const card of cards) assert.equal(card.tagName, "BUTTON");
    const toggle = byText<HTMLButtonElement>(
      detail,
      "button",
      "View evidence",
    )!;
    assert.ok(toggle);
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    const viewer = () => detail.querySelector("section[aria-label]");
    assert.equal(viewer(), null);
    click(toggle);
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.ok(viewer(), "relationship viewer opens");
    click(toggle);
    assert.equal(viewer(), null);
    // An evidence card opens the same viewer.
    click(cards[0]!);
    assert.ok(viewer());
  });

  it("offers Open legal source only when the citation has verified pins", async () => {
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
      turn("Rule-2", "Privacy notice", "COMPLIANT", 1),
    ]);
    const link = byText<HTMLAnchorElement>(
      detailOf(root),
      "a",
      "Open legal source",
    );
    assert.ok(link, "the first citation is verified and pinned");
    assert.equal(link.getAttribute("href"), `/laws/${PINNED_DOCUMENT_ROW}?locator=art-23%3A%3Acl-2%3A%3Apt-b&assessmentId=${ASSESSMENT_ID}`);
    click(rows(root)[1]!);
    assert.equal(
      byText(detailOf(root), "a", "Open legal source"),
      null,
      "200/2024/NĐ-CP is unknown, so no link is invented",
    );
  });

  it("is localized for Vietnamese", async () => {
    setAppLocale("vi");
    const root = await mount([
      turn("Rule-1", "Account-log retention", "NON_COMPLIANT", 2),
    ]);
    const text = root.textContent ?? "";
    assert.match(text, /Điều khoản đã có kết quả/);
    assert.match(text, /Yêu cầu pháp lý gốc/);
    assert.match(text, /Mở nguồn pháp lý/);
    assert.doesNotMatch(
      text,
      /Rules with results|linked evidence|Original legal requirement/,
    );
  });
});
