import { describe, expect, it, jest } from "@jest/globals";
import {
  ACTIVE_BASELINE_ITEM_STATUSES as S,
  LEGAL_RULE_PREPARATION_STATES as P,
} from "@lcsp/contracts/legal-rule-catalog";
import { ActiveBaselineService } from "./active-baseline.service.js";

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const item = (over: Record<string, unknown>) => ({
  id: uuid(1),
  legalRuleId: "LR-1",
  state: P.PREPARED,
  lastResultId: uuid(10),
  lastResultRevision: 1,
  assessmentRuleCount: 2,
  ...over,
});

function build(opts: {
  active: { id: string; selectedPreparationResults: unknown } | null;
  legalRules?: Array<{ id: string; legalRuleId: string }>;
  items?: Array<Record<string, unknown>>;
}) {
  const tx = {
    complianceRuleSetVersion: {
      findFirst: jest.fn(() => Promise.resolve(opts.active)),
    },
    legalRule: {
      findMany: jest.fn(() => Promise.resolve(opts.legalRules ?? [])),
    },
  };
  const prisma = {
    $transaction: (fn: (t: unknown) => unknown) => Promise.resolve(fn(tx)),
  };
  const catalogs = {
    entries: jest.fn(() => Promise.resolve({ items: opts.items ?? [] })),
  };
  return new ActiveBaselineService(prisma as never, catalogs as never);
}

const manifestEntry = { ruleId: uuid(99), resultId: uuid(10), revision: 1 };

describe("ActiveBaselineService", () => {
  it("returns an empty baseline when nothing is ACTIVE", async () => {
    expect(await build({ active: null }).load(uuid(5), "cid")).toEqual({
      activeRuleSetVersionId: null,
      items: [],
    });
  });

  it("returns no items when the ACTIVE Rule Set has no selected-result manifest", async () => {
    const result = await build({
      active: { id: uuid(7), selectedPreparationResults: null },
    }).load(uuid(5), "cid");
    expect(result).toEqual({ activeRuleSetVersionId: uuid(7), items: [] });
  });

  it("classifies CURRENT, STALE and MISSING by legalRuleId", async () => {
    const service = build({
      active: {
        id: uuid(7),
        selectedPreparationResults: [
          manifestEntry,
          { ruleId: uuid(98), resultId: uuid(20), revision: 1 },
          { ruleId: uuid(97), resultId: uuid(30), revision: 1 },
        ],
      },
      legalRules: [
        { id: uuid(99), legalRuleId: "LR-1" },
        { id: uuid(98), legalRuleId: "LR-2" },
        { id: uuid(97), legalRuleId: "LR-3" },
      ],
      items: [
        item({}), // LR-1: same result -> CURRENT
        item({
          id: uuid(2),
          legalRuleId: "LR-2",
          lastResultId: uuid(21),
          lastResultRevision: 2,
        }), // newer revision -> STALE
      ],
    });
    const { items } = await service.load(uuid(5), "cid");
    expect(items).toEqual([
      {
        ruleId: uuid(1),
        legalRuleId: "LR-1",
        status: S.CURRENT,
        resultId: uuid(10),
        revision: 1,
      },
      {
        ruleId: uuid(2),
        legalRuleId: "LR-2",
        status: S.STALE,
        resultId: uuid(21),
        revision: 2,
      },
      {
        ruleId: null,
        legalRuleId: "LR-3",
        status: S.MISSING,
        resultId: null,
        revision: null,
      },
    ]);
  });

  it("reports a manifest rule whose LegalRule row no longer exists as MISSING instead of dropping it", async () => {
    const service = build({
      active: { id: uuid(7), selectedPreparationResults: [manifestEntry] },
      legalRules: [],
      items: [],
    });
    const { items } = await service.load(uuid(5), "cid");
    expect(items).toEqual([
      {
        ruleId: null,
        legalRuleId: manifestEntry.ruleId,
        status: S.MISSING,
        resultId: null,
        revision: null,
      },
    ]);
  });

  it("marks a rule STALE when its latest result is not selectable", async () => {
    const service = build({
      active: { id: uuid(7), selectedPreparationResults: [manifestEntry] },
      legalRules: [{ id: uuid(99), legalRuleId: "LR-1" }],
      items: [item({ state: P.STALE })],
    });
    const { items } = await service.load(uuid(5), "cid");
    expect(items[0]).toMatchObject({ status: S.STALE });
  });
});
