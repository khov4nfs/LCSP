import {
  DEFAULT_FAILURE_THRESHOLD,
  isCircuitOpen,
  recordFailure,
  recordSuccess,
} from "./circuit-breaker.js";

describe("circuit breaker", () => {
  it("stays closed below the threshold and opens exactly at it", () => {
    expect(isCircuitOpen(4, 5)).toBe(false);
    expect(isCircuitOpen(5, 5)).toBe(true);
    expect(isCircuitOpen(9, 5)).toBe(true);
  });

  it("defaults to five failures and ignores an invalid threshold", () => {
    expect(DEFAULT_FAILURE_THRESHOLD).toBe(5);
    expect(isCircuitOpen(4)).toBe(false);
    expect(isCircuitOpen(5)).toBe(true);
    expect(isCircuitOpen(4, 0)).toBe(false);
    expect(isCircuitOpen(5, Number.NaN)).toBe(true);
  });

  it("opens on the failure that reaches the threshold, never earlier", () => {
    let count = 0;
    const opened: boolean[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const next = recordFailure(count, 5);
      count = next.consecutiveFailures;
      opened.push(next.open);
    }
    expect(opened).toEqual([false, false, false, false, true]);
  });

  it("resets the counter on success", () => {
    expect(recordSuccess()).toBe(0);
    expect(recordFailure(recordSuccess(), 5)).toEqual({
      consecutiveFailures: 1,
      open: false,
    });
  });
});
