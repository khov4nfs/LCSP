import { COMPLIANCE_MONITOR_RUN_STATUSES } from "@lcsp/contracts/compliance-monitoring";

import {
  estimateReassessmentCredits,
  monthlyBudgetWindow,
  summarizeBudgetUsage,
} from "./budget-policy.js";

const NOW = new Date("2026-12-18T10:00:00.000Z");
const run = (
  status: keyof typeof COMPLIANCE_MONITOR_RUN_STATUSES,
  estimatedCredits: number,
  startedAt: string,
) => ({
  status: COMPLIANCE_MONITOR_RUN_STATUSES[status],
  estimatedCredits,
  startedAt: new Date(startedAt),
});

describe("budget policy", () => {
  it("uses the UTC calendar month as the window", () => {
    expect(monthlyBudgetWindow(NOW)).toEqual({
      start: new Date("2026-12-01T00:00:00.000Z"),
      end: new Date("2027-01-01T00:00:00.000Z"),
    });
    // 23:30 UTC on the last day of November is still November, whatever the server zone is.
    expect(
      monthlyBudgetWindow(new Date("2026-11-30T23:30:00.000Z")).start,
    ).toEqual(new Date("2026-11-01T00:00:00.000Z"));
    expect(
      monthlyBudgetWindow(new Date("2026-12-31T23:59:59.999Z")).end,
    ).toEqual(new Date("2027-01-01T00:00:00.000Z"));
  });

  it("counts RUNNING and COMPLETED runs of this month only", () => {
    const usage = summarizeBudgetUsage(
      [
        run("RUNNING", 10, "2026-12-02T00:00:00.000Z"),
        run("COMPLETED", 20, "2026-12-05T00:00:00.000Z"),
        run("FAILED", 500, "2026-12-06T00:00:00.000Z"),
        run("CANCELLED", 500, "2026-12-07T00:00:00.000Z"),
        run("COMPLETED", 900, "2026-11-30T23:59:59.999Z"),
        run("COMPLETED", 5, "2026-12-01T00:00:00.000Z"),
      ],
      NOW,
    );
    expect(usage).toEqual({ monthSpendCredits: 35, runningRuns: 1 });
  });

  it("counts a run still RUNNING from last month for concurrency but not for spend", () => {
    expect(
      summarizeBudgetUsage(
        [run("RUNNING", 40, "2026-11-29T00:00:00.000Z")],
        NOW,
      ),
    ).toEqual({ monthSpendCredits: 0, runningRuns: 1 });
  });

  it("is zero for an empty ledger", () => {
    expect(summarizeBudgetUsage([], NOW)).toEqual({
      monthSpendCredits: 0,
      runningRuns: 0,
    });
  });

  describe("estimateReassessmentCredits", () => {
    const base = { microcreditsPerCredit: 1_000_000n };

    it("averages settled credits per executed rule and rounds up", () => {
      // 10 credits over 4 rules = 2.5 per rule; 3 rules = 7.5 -> 8.
      expect(
        estimateReassessmentCredits({
          ...base,
          settledMicrocredits: 10_000_000n,
          executedRules: 4,
          rulesToExecute: 3,
        }),
      ).toBe(8);
    });

    it("is null without settled usage or executed rules", () => {
      expect(
        estimateReassessmentCredits({
          ...base,
          settledMicrocredits: 0n,
          executedRules: 4,
          rulesToExecute: 3,
        }),
      ).toBeNull();
      expect(
        estimateReassessmentCredits({
          ...base,
          settledMicrocredits: 10_000_000n,
          executedRules: 0,
          rulesToExecute: 3,
        }),
      ).toBeNull();
    });

    it("is zero when no rule needs executing", () => {
      expect(
        estimateReassessmentCredits({
          ...base,
          settledMicrocredits: 10_000_000n,
          executedRules: 4,
          rulesToExecute: 0,
        }),
      ).toBe(0);
    });
  });
});
