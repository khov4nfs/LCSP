import { describe, expect, it } from "@jest/globals";
import { COMPLIANCE_CHANGE_EVENT_STATES } from "@lcsp/contracts/compliance-monitoring";

import {
  COALESCE_ACTIONS,
  coalesce,
  repositoryVersionChangedDedupeKey,
  type CoalescableEvent,
  type HeadObservation,
} from "./event-coalescing.js";

const SETTLE_MS = 10 * 60 * 1000;
const T0 = new Date("2026-12-18T10:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const BASE = "a".repeat(40);
const HEAD_1 = "b".repeat(40);
const HEAD_2 = "c".repeat(40);

const observation = (
  head: string,
  overrides: Partial<HeadObservation> = {},
): HeadObservation => ({
  repositoryKey: "api",
  baselineCommit: BASE,
  head,
  handled: false,
  ...overrides,
});

const event = (
  overrides: Partial<CoalescableEvent> = {},
): CoalescableEvent => ({
  state: COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
  settleAt: at(SETTLE_MS),
  targets: { api: { baseCommit: BASE, targetCommit: HEAD_1 } },
  ...overrides,
});

describe("coalesce", () => {
  it("opens one COALESCING event on the first observation with a settle time", () => {
    expect(coalesce(null, observation(HEAD_1), T0, SETTLE_MS)).toEqual({
      action: COALESCE_ACTIONS.CREATE,
      targets: { api: { baseCommit: BASE, targetCommit: HEAD_1 } },
      settleAt: at(SETTLE_MS),
    });
  });

  it("does nothing while the head still equals the baseline and no event is open", () => {
    expect(coalesce(null, observation(BASE), T0, SETTLE_MS)).toEqual({
      action: COALESCE_ACTIONS.NONE,
    });
  });

  it("extends the settle time and replaces the target when another push arrives inside the window", () => {
    const decision = coalesce(
      event(),
      observation(HEAD_2),
      at(3 * 60 * 1000),
      SETTLE_MS,
    );
    expect(decision).toEqual({
      action: COALESCE_ACTIONS.UPDATE,
      targets: { api: { baseCommit: BASE, targetCommit: HEAD_2 } },
      settleAt: at(3 * 60 * 1000 + SETTLE_MS),
    });
  });

  it("keeps one event for several repositories and keeps the other repository's target", () => {
    const decision = coalesce(
      event(),
      observation(HEAD_2, {
        repositoryKey: "web",
        baselineCommit: "d".repeat(40),
      }),
      at(60_000),
      SETTLE_MS,
    );
    expect(decision).toMatchObject({
      action: COALESCE_ACTIONS.UPDATE,
      targets: {
        api: { baseCommit: BASE, targetCommit: HEAD_1 },
        web: { baseCommit: "d".repeat(40), targetCommit: HEAD_2 },
      },
    });
  });

  it("does nothing while the window is open and the head is unchanged", () => {
    expect(
      coalesce(event(), observation(HEAD_1), at(SETTLE_MS - 1), SETTLE_MS),
    ).toEqual({ action: COALESCE_ACTIONS.NONE });
  });

  it("promotes the event to READY once the window elapsed with a stable head", () => {
    expect(
      coalesce(event(), observation(HEAD_1), at(SETTLE_MS), SETTLE_MS),
    ).toEqual({ action: COALESCE_ACTIONS.PROMOTE });
  });

  it("leaves a READY event with an unchanged head alone", () => {
    expect(
      coalesce(
        event({ state: COMPLIANCE_CHANGE_EVENT_STATES.READY }),
        observation(HEAD_1),
        at(SETTLE_MS * 2),
        SETTLE_MS,
      ),
    ).toEqual({ action: COALESCE_ACTIONS.NONE });
  });

  it("moves a READY event back into the window when the head moves again", () => {
    expect(
      coalesce(
        event({ state: COMPLIANCE_CHANGE_EVENT_STATES.READY }),
        observation(HEAD_2),
        at(SETTLE_MS * 2),
        SETTLE_MS,
      ),
    ).toMatchObject({ action: COALESCE_ACTIONS.UPDATE });
  });

  it("supersedes the event when the head returns to the baseline inside the window", () => {
    expect(coalesce(event(), observation(BASE), at(60_000), SETTLE_MS)).toEqual(
      { action: COALESCE_ACTIONS.SUPERSEDE },
    );
  });

  it("only drops the reverted repository when another repository still changed", () => {
    const multi = event({
      targets: {
        api: { baseCommit: BASE, targetCommit: HEAD_1 },
        web: { baseCommit: "d".repeat(40), targetCommit: HEAD_2 },
      },
    });
    expect(
      coalesce(multi, observation(BASE), at(60_000), SETTLE_MS),
    ).toMatchObject({
      action: COALESCE_ACTIONS.UPDATE,
      targets: { web: { baseCommit: "d".repeat(40), targetCommit: HEAD_2 } },
    });
  });

  it("is a no-op for a head already handled by a settled event", () => {
    expect(
      coalesce(null, observation(HEAD_1, { handled: true }), T0, SETTLE_MS),
    ).toEqual({ action: COALESCE_ACTIONS.NONE });
  });

  it("supersedes the open event when the head returns to a commit that was already handled", () => {
    expect(
      coalesce(
        event(),
        observation(HEAD_2, { handled: true }),
        at(60_000),
        SETTLE_MS,
      ),
    ).toEqual({ action: COALESCE_ACTIONS.SUPERSEDE });
  });

  it("never edits an event awaiting approval in place", () => {
    const awaiting = event({
      state: COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
      settleAt: null,
    });
    expect(
      coalesce(awaiting, observation(HEAD_1), at(SETTLE_MS * 3), SETTLE_MS),
    ).toEqual({ action: COALESCE_ACTIONS.NONE });
    expect(
      coalesce(awaiting, observation(HEAD_2), at(SETTLE_MS * 3), SETTLE_MS),
    ).toMatchObject({
      action: COALESCE_ACTIONS.REPLACE,
      targets: { api: { baseCommit: BASE, targetCommit: HEAD_2 } },
    });
  });

  it("compares commits case-insensitively", () => {
    expect(
      coalesce(null, observation(BASE.toUpperCase()), T0, SETTLE_MS),
    ).toEqual({ action: COALESCE_ACTIONS.NONE });
  });
});

describe("repositoryVersionChangedDedupeKey", () => {
  it("is scoped by monitor, repository and head", () => {
    expect(repositoryVersionChangedDedupeKey("m1", "api", HEAD_1)).toBe(
      `REPOSITORY_VERSION_CHANGED:m1:api:${HEAD_1}`,
    );
    expect(
      repositoryVersionChangedDedupeKey("m1", "api", HEAD_1.toUpperCase()),
    ).toBe(repositoryVersionChangedDedupeKey("m1", "api", HEAD_1));
  });
});
