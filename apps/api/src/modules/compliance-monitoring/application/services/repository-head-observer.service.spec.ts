import { fakeComplianceOutbox } from "../../../../../test/support/compliance-outbox-fake.js";
import { describe, expect, it, jest } from "@jest/globals";
import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
} from "@lcsp/contracts/compliance-monitoring";
import { GITHUB_CREDENTIAL_ERROR_CODES } from "@lcsp/contracts/github-integration";
import { HttpStatus } from "@nestjs/common";

import {
  fakeObservationPrisma,
  type FakeMonitorSeed,
} from "../../../../../test/support/compliance-monitor-observation-fakes.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import type { RepositoryRevisionResolver } from "../../../github-integration/application/services/repository-revision-resolver.service.js";
import type { ComplianceMonitoringOptions } from "../../config/compliance-monitoring.config.js";
import { repositoryVersionChangedDedupeKey } from "../../domain/event-coalescing.js";
import { FreshnessProjectorService } from "./freshness-projector.service.js";
import {
  OBSERVATION_OUTCOMES,
  RepositoryHeadObserverService,
  type ClaimedRepository,
} from "./repository-head-observer.service.js";

const OWNER = "owner-1";
const MONITOR = "11111111-1111-4111-8111-111111111111";
const BASE = "a".repeat(40);
const HEAD_1 = "b".repeat(40);
const HEAD_2 = "c".repeat(40);
const SETTLE_MS = 10 * 60 * 1000;
const POLL_MS = 15 * 60 * 1000;
const T0 = new Date("2026-12-18T10:00:00.000Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

const OPTIONS: ComplianceMonitoringOptions = {
  enabled: true,
  pollIntervalMs: POLL_MS,
  settleMs: SETTLE_MS,
  batchSize: 20,
  failureThreshold: 5,
};

const claim = (
  overrides: Partial<ClaimedRepository> = {},
): ClaimedRepository => ({
  monitorId: MONITOR,
  ownerId: OWNER,
  baselineAssessmentId: "assessment-1",
  repositoryKey: "api",
  connectionId: "connection-1",
  repositoryFullName: "acme/api",
  branch: "main",
  baselineCommit: BASE,
  ...overrides,
});

type Step = { commitSha: string } | { failure: Error };

function harness(seed?: Partial<FakeMonitorSeed>) {
  const fake = fakeObservationPrisma({
    id: MONITOR,
    ownerId: OWNER,
    repositories: [{ repositoryKey: "api", baselineCommit: BASE }],
    ...seed,
  });
  const steps: Step[] = [];
  const resolveForReassessment =
    jest.fn<(input: unknown) => Promise<{ commitSha: string }>>();
  resolveForReassessment.mockImplementation(() => {
    const step = steps.shift();
    if (!step) return Promise.reject(new Error("no scripted provider answer"));
    if ("failure" in step) return Promise.reject(step.failure);
    return Promise.resolve({ commitSha: step.commitSha });
  });
  const observer = new RepositoryHeadObserverService(
    fake.prisma,
    { resolveForReassessment } as unknown as RepositoryRevisionResolver,
    new FreshnessProjectorService(),
    // Keep notification delivery in memory while exercising the real enqueuer.
    fakeComplianceOutbox().notifier,
    OPTIONS,
  );
  return {
    ...fake,
    resolveForReassessment,
    /** Queues the provider's next answer. */
    head: (commitSha: string) => steps.push({ commitSha }),
    fail: (failure: Error) => steps.push({ failure }),
    observe: (now: Date, overrides: Partial<ClaimedRepository> = {}) =>
      observer.observe(claim(overrides), now),
  };
}

const accessLost = () =>
  problemException(REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST, "cid", {
    status: HttpStatus.CONFLICT,
  });
const notResolvable = () =>
  problemException(REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE, "cid", {
    status: HttpStatus.UNPROCESSABLE_ENTITY,
  });
const rateLimited = () =>
  problemException(GITHUB_CREDENTIAL_ERROR_CODES.providerRateLimited, "cid", {
    status: HttpStatus.TOO_MANY_REQUESTS,
  });

describe("RepositoryHeadObserverService head observation", () => {
  it("only refreshes the observation when the head equals the baseline", async () => {
    const h = harness();
    h.head(BASE);

    await expect(h.observe(T0)).resolves.toBe(
      OBSERVATION_OUTCOMES.HEAD_UNCHANGED,
    );

    expect(h.repository("api")).toMatchObject({
      lastObservedCommit: BASE,
      lastObservedAt: T0,
      state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
    });
    expect(h.events).toEqual([]);
    expect(h.monitor.freshnessStatus).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
    );
  });

  it("looks up only the subscribed branch with the owner's connection and never an untracked branch", async () => {
    const h = harness();
    h.head(BASE);
    await h.observe(T0, { branch: "release" });
    expect(h.resolveForReassessment).toHaveBeenCalledTimes(1);
    expect(h.resolveForReassessment).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: OWNER,
        assessmentId: "assessment-1",
        connectionId: "connection-1",
        selector: { branch: "release" },
      }),
    );
    // Pushes to other branches are never looked at, so they cannot create anything.
    expect(h.events).toEqual([]);
  });

  it("opens one COALESCING event with the commit pair and a settle time when the head moved", async () => {
    const h = harness();
    h.head(HEAD_1);

    await expect(h.observe(T0)).resolves.toBe(
      OBSERVATION_OUTCOMES.CHANGE_RECORDED,
    );

    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      monitorId: MONITOR,
      ownerId: OWNER,
      kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
      state: COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
      dedupeKey: repositoryVersionChangedDedupeKey(MONITOR, "api", HEAD_1),
      payload: {
        repositories: { api: { baseCommit: BASE, targetCommit: HEAD_1 } },
      },
      settleAt: at(SETTLE_MS),
    });
    expect(h.monitor).toMatchObject({
      freshnessStatus: COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED,
    });
  });

  it("keeps one event when the head moves again inside the window, extending it and replacing the target", async () => {
    const h = harness();
    h.head(HEAD_1);
    h.head(HEAD_2);
    await h.observe(T0);

    await h.observe(at(3 * 60_000));

    expect(h.events).toHaveLength(1);
    expect(h.events[0]).toMatchObject({
      state: COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
      payload: {
        repositories: { api: { baseCommit: BASE, targetCommit: HEAD_2 } },
      },
      settleAt: at(3 * 60_000 + SETTLE_MS),
      dedupeKey: repositoryVersionChangedDedupeKey(MONITOR, "api", HEAD_2),
    });
  });

  it("makes the event READY once the window elapsed with a stable head", async () => {
    const h = harness();
    h.head(HEAD_1);
    h.head(HEAD_1);
    await h.observe(T0);

    await expect(h.observe(at(SETTLE_MS))).resolves.toBe(
      OBSERVATION_OUTCOMES.CHANGE_SETTLED,
    );

    expect(h.events).toHaveLength(1);
    expect(h.events[0]?.state).toBe(COMPLIANCE_CHANGE_EVENT_STATES.READY);
  });

  it("supersedes the event when the head returns to the baseline inside the window", async () => {
    const h = harness();
    h.head(HEAD_1);
    h.head(BASE);
    await h.observe(T0);

    await expect(h.observe(at(60_000))).resolves.toBe(
      OBSERVATION_OUTCOMES.CHANGE_CLEARED,
    );

    expect(h.events[0]?.state).toBe(COMPLIANCE_CHANGE_EVENT_STATES.SUPERSEDED);
    expect(h.monitor.freshnessStatus).toBe(
      COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
    );

    // The same head may later open a fresh event: the superseded one gave up its dedupe key.
    h.head(HEAD_1);
    await h.observe(at(2 * 60_000));
    expect(h.events).toHaveLength(2);
    expect(h.events[1]?.state).toBe(COMPLIANCE_CHANGE_EVENT_STATES.COALESCING);
  });

  it.each([
    COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED,
    COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED,
  ])(
    "opens nothing for a head already handled by a %s event",
    async (state) => {
      const h = harness();
      h.events.push({
        id: "old",
        monitorId: MONITOR,
        ownerId: OWNER,
        kind: COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
        state,
        dedupeKey: repositoryVersionChangedDedupeKey(MONITOR, "api", HEAD_1),
        payload: {},
      });
      h.head(HEAD_1);

      await h.observe(T0);

      expect(h.events).toHaveLength(1);
      expect(h.events[0]?.state).toBe(state);
    },
  );

  it("coalesces several repositories of one monitor into one event", async () => {
    const h = harness({
      repositories: [
        { repositoryKey: "api", baselineCommit: BASE },
        { repositoryKey: "web", baselineCommit: "d".repeat(40) },
      ],
    });
    h.head(HEAD_1);
    h.head(HEAD_2);
    await h.observe(T0);
    await h.observe(at(60_000), {
      repositoryKey: "web",
      baselineCommit: "d".repeat(40),
    });

    expect(h.events).toHaveLength(1);
    expect(h.events[0]?.payload).toEqual({
      repositories: {
        api: { baseCommit: BASE, targetCommit: HEAD_1 },
        web: { baseCommit: "d".repeat(40), targetCommit: HEAD_2 },
      },
    });
  });
});

describe("RepositoryHeadObserverService lifecycle", () => {
  it("pauses the monitor and marks the repository ACCESS_LOST when the credential no longer works", async () => {
    const h = harness({
      repositories: [
        { repositoryKey: "api", baselineCommit: BASE },
        { repositoryKey: "web", baselineCommit: BASE },
      ],
    });
    h.fail(accessLost());

    await expect(h.observe(T0)).resolves.toBe(OBSERVATION_OUTCOMES.ACCESS_LOST);

    expect(h.repository("api").state).toBe(
      COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
    );
    expect(h.repository("web").state).toBe(
      COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
    );
    expect(h.monitor).toMatchObject({
      enabled: false,
      pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST,
      freshnessStatus: COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE,
    });
    expect(h.events).toEqual([]);
  });

  it("needs two consecutive missing-branch observations before the branch counts as deleted", async () => {
    const h = harness();
    h.fail(notResolvable());
    await expect(h.observe(T0)).resolves.toBe(
      OBSERVATION_OUTCOMES.BRANCH_MISSING,
    );
    expect(h.repository("api")).toMatchObject({
      state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
      branchMissCount: 1,
    });
    expect(h.monitor).toMatchObject({ enabled: true, pausedReason: null });

    h.fail(notResolvable());
    await expect(h.observe(at(POLL_MS))).resolves.toBe(
      OBSERVATION_OUTCOMES.BRANCH_DELETED,
    );
    expect(h.repository("api").state).toBe(
      COMPLIANCE_MONITOR_REPOSITORY_STATES.BRANCH_DELETED,
    );
    expect(h.monitor).toMatchObject({
      enabled: false,
      pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.BRANCH_DELETED,
      freshnessStatus: COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED,
    });
  });

  it("does not count a missing branch that was found again in between", async () => {
    const h = harness();
    h.fail(notResolvable());
    h.head(BASE);
    h.fail(notResolvable());
    await h.observe(T0);
    await h.observe(at(POLL_MS));
    await h.observe(at(2 * POLL_MS));
    expect(h.repository("api")).toMatchObject({
      state: COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
      branchMissCount: 1,
    });
    expect(h.monitor.enabled).toBe(true);
  });

  it("backs off exponentially on transient provider errors, counts failures and records nothing else", async () => {
    const h = harness();
    h.fail(rateLimited());
    h.fail(new Error("socket hang up"));

    await expect(h.observe(T0)).resolves.toBe(OBSERVATION_OUTCOMES.BACKED_OFF);
    expect(h.monitor.consecutiveFailures).toBe(1);
    expect(h.repository("api").nextCheckAt).toEqual(at(POLL_MS));

    await h.observe(at(POLL_MS));
    expect(h.monitor.consecutiveFailures).toBe(2);
    expect(h.repository("api").nextCheckAt).toEqual(at(POLL_MS + 2 * POLL_MS));

    expect(h.events).toEqual([]);
    expect(h.repository("api").state).toBe(
      COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
    );
    expect(h.monitor).toMatchObject({
      enabled: true,
      pausedReason: null,
      freshnessStatus: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
    });
  });

  it("caps the back-off and resets the failure counter after a successful observation", async () => {
    const h = harness({ consecutiveFailures: 30 });
    h.fail(rateLimited());
    await h.observe(T0);
    expect(h.repository("api").nextCheckAt).toEqual(at(6 * 60 * 60 * 1000));

    h.head(BASE);
    await h.observe(at(7 * 60 * 60 * 1000));
    expect(h.monitor.consecutiveFailures).toBe(0);
  });

  it("ignores a disabled or git-unwatching monitor and a repository that is no longer active", async () => {
    for (const seed of [
      { enabled: false, pausedReason: COMPLIANCE_MONITOR_PAUSE_REASONS.USER },
      { monitorGitChanges: false },
    ]) {
      const h = harness(seed);
      h.head(HEAD_1);
      await expect(h.observe(T0)).resolves.toBe(OBSERVATION_OUTCOMES.SKIPPED);
      expect(h.events).toEqual([]);
    }
    const h = harness();
    h.repository("api").state = COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED;
    h.head(HEAD_1);
    await expect(h.observe(T0)).resolves.toBe(OBSERVATION_OUTCOMES.SKIPPED);
    expect(h.events).toEqual([]);
    expect(h.repository("api").lastObservedCommit).toBeNull();
  });

  it("ignores another owner's claim", async () => {
    const h = harness();
    h.head(HEAD_1);
    await expect(h.observe(T0, { ownerId: "intruder" })).resolves.toBe(
      OBSERVATION_OUTCOMES.SKIPPED,
    );
    expect(h.events).toEqual([]);
  });
});
