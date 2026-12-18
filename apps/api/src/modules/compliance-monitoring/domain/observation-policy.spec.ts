import { describe, expect, it } from "@jest/globals";
import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import { GITHUB_CREDENTIAL_ERROR_CODES } from "@lcsp/contracts/github-integration";

import { MONITOR_BACKOFF_CAP_MS } from "../config/compliance-monitoring.config.js";
import {
  backoffDelayMs,
  classifyHeadFailure,
  HEAD_FAILURE_KINDS,
} from "./observation-policy.js";

describe("classifyHeadFailure", () => {
  it("maps lost access, missing branch and everything else", () => {
    expect(
      classifyHeadFailure(REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST),
    ).toBe(HEAD_FAILURE_KINDS.ACCESS_LOST);
    expect(
      classifyHeadFailure(REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE),
    ).toBe(HEAD_FAILURE_KINDS.BRANCH_NOT_FOUND);
    expect(
      classifyHeadFailure(GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited),
    ).toBe(HEAD_FAILURE_KINDS.TRANSIENT);
    expect(
      classifyHeadFailure(GITHUB_CREDENTIAL_ERROR_CODES.providerTimeout),
    ).toBe(HEAD_FAILURE_KINDS.TRANSIENT);
    expect(classifyHeadFailure(undefined)).toBe(HEAD_FAILURE_KINDS.TRANSIENT);
  });
});

describe("backoffDelayMs", () => {
  const POLL = 15 * 60 * 1000;

  it("doubles per consecutive failure starting at the poll interval", () => {
    expect([1, 2, 3].map((n) => backoffDelayMs(n, POLL))).toEqual([
      POLL,
      2 * POLL,
      4 * POLL,
    ]);
  });

  it("never exceeds the cap and treats zero failures as the first", () => {
    expect(backoffDelayMs(50, POLL)).toBe(MONITOR_BACKOFF_CAP_MS);
    expect(backoffDelayMs(0, POLL)).toBe(POLL);
  });

  it("never shortens a poll interval that is already longer than the cap", () => {
    const long = MONITOR_BACKOFF_CAP_MS * 2;
    expect(backoffDelayMs(5, long)).toBe(long);
  });
});
