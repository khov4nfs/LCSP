import { describe, expect, it, jest } from "@jest/globals";
import { LegalRuleCatalogService } from "./legal-rule-catalog.service.js";
import { LEGAL_RULE_PREPARATION_STATES as S } from "@lcsp/contracts/legal-rule-catalog";

describe("LegalRuleCatalogService.list bounded projection", () => {
  it("orders source articles and clauses numerically before taking a page", async () => {
    const all = [
      "art-11",
      "art-3::cl-10",
      "art-10",
      "art-3::cl-2::pt-đ",
      "art-3::cl-2::pt-d",
    ].map((locator, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      legalRuleId: `hash-order-${index}`,
      title: locator,
      description: "",
      citationLocatorRefs: [{ documentId: "law", locator }],
      state: S.NOT_PREPARED,
      ineligibleReason: null,
      lastResultId: null,
      lastRunId: null,
      lastResultRevision: null,
      lastOutcome: null,
      assessmentRuleCount: 0,
      input: null,
    }));
    const catalog = {
      id: "catalog",
      version: "v1",
      revision: 1,
      legalSourceVersionId: "source",
    };
    const tx = {
      legalRuleCatalogVersion: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            legalSourceVersion: { documents: [{ documentId: "law" }] },
            rules: all,
          }),
        ),
      },
      $queryRaw: jest.fn(() =>
        Promise.resolve([{ eligible: BigInt(all.length) }]),
      ),
    };
    const service = new LegalRuleCatalogService(
      {
        $transaction: (callback: (client: typeof tx) => unknown) =>
          callback(tx),
      } as never,
      {} as never,
      {} as never,
    );
    // Emulate the detail read without assuming that database ID order is document order.
    jest.spyOn(service, "entries").mockImplementation((...args) => {
      const window = args[3]!;
      return Promise.resolve({
        catalog: catalog as never,
        items: window.ruleIds!.map((id) => all.find((item) => item.id === id)!),
      });
    });

    const first = await service.list(
      "catalog",
      { search: "", page: 1, limit: 2 },
      "cid",
    );
    const next = await service.list(
      "catalog",
      { search: "", page: 2, limit: 2 },
      "cid",
    );
    const last = await service.list(
      "catalog",
      { search: "", page: 3, limit: 2 },
      "cid",
    );
    // Vietnamese point order and numeric clause order span the same page boundary.
    expect(first.items.map(({ title }) => title)).toEqual([
      "art-3::cl-2::pt-d",
      "art-3::cl-2::pt-đ",
    ]);
    expect(next.items.map(({ title }) => title)).toEqual([
      "art-3::cl-10",
      "art-10",
    ]);
    expect(last.items.map(({ title }) => title)).toEqual(["art-11"]);
  });

  it("counts exact filtered results across bounded rule batches without loading the entire catalog", async () => {
    const all = Array.from({ length: 2001 }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      legalRuleId: `rule-${String(index).padStart(4, "0")}`,
      title: `Rule ${index}`,
      description: "",
      // The first and last matching rules straddle the service's projection batch boundary.
      citationLocatorRefs: [
        {
          documentId: index % 2000 === 0 ? "target" : "other",
          locator: "art-1",
        },
      ],
      state: index % 2 === 0 ? S.PREPARED : S.INELIGIBLE,
      ineligibleReason: index % 2 === 0 ? null : "CITATION_INVALID",
      lastResultId: null,
      lastRunId: null,
      lastResultRevision: null,
      lastOutcome: null,
      assessmentRuleCount: index % 2 === 0 ? 1 : 0,
      input: null,
    }));
    const catalog = {
      id: "catalog",
      version: "v1",
      revision: 1,
      legalSourceVersionId: "source",
    };
    const tx = {
      legalRuleCatalogVersion: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            ...catalog,
            legalSourceVersion: {
              documents: [{ documentId: "target" }, { documentId: "other" }],
            },
            rules: all,
          }),
        ),
      },
      $queryRaw: jest.fn(() => Promise.resolve([{ eligible: 2n }])),
    };
    const transaction = jest
      .fn<(callback: (tx: unknown) => Promise<unknown>) => Promise<unknown>>()
      .mockImplementation((callback) => callback(tx));
    const service = new LegalRuleCatalogService(
      { $transaction: transaction } as never,
      {} as never,
      {} as never,
    );
    const entries = jest
      .spyOn(service, "entries")
      .mockImplementation((...args) => {
        const window = args[3];
        // Simulate the ordered projection while retaining the bounded-ID assertion.
        return Promise.resolve({
          catalog: catalog as never,
          items: (window?.ruleIds
            ? window.ruleIds.map((id) => allById.get(id)!)
            : all) as never,
        });
      });
    const allById = new Map(all.map((item) => [item.id, item]));

    const page = await service.list(
      "catalog",
      {
        page: 2,
        limit: 20,
        search: "",
        state: S.PREPARED,
        withAssessmentRules: true,
      },
      "cid",
    );

    expect(page.total).toBe(1001);
    expect(page.eligibleTotal).toBe(1001);
    expect(page.items).toHaveLength(20);
    expect(page.items[0]?.legalRuleId).toBe("rule-0038");
    expect(entries.mock.calls.length).toBeGreaterThan(1);
    expect(
      entries.mock.calls.every((call) => call[3]!.ruleIds!.length <= 2000),
    ).toBe(true);

    const lastPage = await service.list(
      "catalog",
      { page: 101, limit: 20, search: "Rule", withAssessmentRules: false },
      "cid",
    );
    expect(lastPage.total).toBe(2001);
    expect(lastPage.eligibleTotal).toBe(1001);
    expect(lastPage.items.map((item) => item.legalRuleId)).toEqual([
      "rule-1999",
    ]);

    const documentPage = await service.list(
      "catalog",
      { page: 2, limit: 1, search: "", documentId: "target" },
      "cid",
    );
    expect(documentPage.total).toBe(2);
    expect(documentPage.eligibleTotal).toBe(2);
    expect(documentPage.items.map((item) => item.legalRuleId)).toEqual([
      "rule-2000",
    ]);
  });
});
