import { HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants.js";
import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";

import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import type { LegalDiscoveryBackfillService } from "../../application/services/legal-discovery-backfill.service.js";
import type { LegalDiscoveryIngestionService } from "../../application/services/legal-discovery-ingestion.service.js";
import type { LegalDiscoveryReviewService } from "../../application/services/legal-discovery-review.service.js";
import { LegalDiscoveryAdminController } from "./legal-discovery-admin.controller.js";

type AsyncFn = (...args: unknown[]) => Promise<unknown>;

const route = (name: string) =>
  Object.getOwnPropertyDescriptor(LegalDiscoveryAdminController.prototype, name)
    ?.value as object;
const ID = "11111111-1111-4111-8111-111111111111";
const req = {
  correlationId: "corr-1",
  rbacContext: { userId: "admin-1" },
} as never;

function build() {
  const review = {
    listCandidates: jest
      .fn<AsyncFn>()
      .mockResolvedValue({ items: [], nextCursor: null }),
    approve: jest.fn<AsyncFn>().mockResolvedValue({ id: ID }),
    dismiss: jest.fn<AsyncFn>().mockResolvedValue({ id: ID }),
    promote: jest.fn<AsyncFn>().mockResolvedValue({ id: ID }),
    listAlerts: jest
      .fn<AsyncFn>()
      .mockResolvedValue({ items: [], nextCursor: null }),
    acknowledgeAlert: jest.fn<AsyncFn>().mockResolvedValue({ id: ID }),
  };
  const ingestion = {
    listJobStates: jest.fn<AsyncFn>().mockResolvedValue({ items: [] }),
  };
  const backfill = {
    isEnabled: jest.fn<() => boolean>().mockReturnValue(true),
    start: jest.fn<AsyncFn>().mockResolvedValue({ runState: "RUNNING" }),
    stop: jest.fn<AsyncFn>().mockResolvedValue({ runState: "STOPPED" }),
  };
  const controller = new LegalDiscoveryAdminController(
    review as unknown as LegalDiscoveryReviewService,
    ingestion as unknown as LegalDiscoveryIngestionService,
    backfill as unknown as LegalDiscoveryBackfillService,
  );
  return { controller, review, ingestion, backfill };
}

describe("LegalDiscoveryAdminController", () => {
  it("is mounted under admin/legal-discovery behind the Admin role guard on every route", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, LegalDiscoveryAdminController),
    ).toBe("admin/legal-discovery");
    expect(
      Reflect.getMetadata(RBAC_METADATA_KEY, LegalDiscoveryAdminController),
    ).toEqual({
      type: "roles",
      roles: [AUTH_USER_ROLES.admin],
    });
    expect(
      Reflect.getMetadata(GUARDS_METADATA, LegalDiscoveryAdminController),
    ).toEqual([RbacGuard]);
  });

  it("exposes exactly the review routes", () => {
    const routes = Object.getOwnPropertyNames(
      LegalDiscoveryAdminController.prototype,
    )
      .filter((name) => name !== "constructor")
      .map((name) => [
        Reflect.getMetadata(METHOD_METADATA, route(name)) as RequestMethod,
        Reflect.getMetadata(PATH_METADATA, route(name)) as string,
      ]);
    expect(routes).toEqual(
      expect.arrayContaining([
        [RequestMethod.GET, "candidates"],
        [RequestMethod.POST, "candidates/:id/approve"],
        [RequestMethod.POST, "candidates/:id/dismiss"],
        [RequestMethod.POST, "candidates/:id/promote"],
        [RequestMethod.GET, "alerts"],
        [RequestMethod.POST, "alerts/:id/acknowledge"],
        [RequestMethod.GET, "sources/status"],
        [RequestMethod.POST, "backfill/start"],
        [RequestMethod.POST, "backfill/stop"],
      ]),
    );
    expect(routes).toHaveLength(9);
  });

  it("answers decisions with 200 rather than 201", () => {
    for (const name of [
      "approve",
      "dismiss",
      "promote",
      "acknowledge",
      "startBackfill",
      "stopBackfill",
    ]) {
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, route(name))).toBe(
        HttpStatus.OK,
      );
    }
  });

  it("lists candidates in the success envelope", async () => {
    const { controller, review } = build();
    const query = { status: undefined, limit: 50, cursor: undefined };
    expect(await controller.candidates(query)).toEqual({
      ok: true,
      data: { items: [], nextCursor: null },
    });
    expect(review.listCandidates).toHaveBeenCalledWith(query);
  });

  it.each(["approve", "dismiss", "promote"] as const)(
    "%s passes the admin and correlation id to the review service",
    async (name) => {
      const { controller, review } = build();
      expect(await controller[name](ID, req)).toEqual({
        ok: true,
        data: { id: ID },
      });
      expect(review[name]).toHaveBeenCalledWith({
        candidateId: ID,
        actorId: "admin-1",
        correlationId: "corr-1",
      });
    },
  );

  it("acknowledges an alert as the admin", async () => {
    const { controller, review } = build();
    expect(await controller.acknowledge(ID, req)).toEqual({
      ok: true,
      data: { id: ID },
    });
    expect(review.acknowledgeAlert).toHaveBeenCalledWith({
      alertId: ID,
      actorId: "admin-1",
      correlationId: "corr-1",
    });
  });

  it("lists alerts and source status in the success envelope", async () => {
    const { controller, review, ingestion, backfill } = build();
    const query = { status: undefined, limit: 50, cursor: undefined };
    expect(await controller.alerts(query)).toEqual({
      ok: true,
      data: { items: [], nextCursor: null },
    });
    expect(review.listAlerts).toHaveBeenCalledWith(query);
    expect(await controller.sourceStatus()).toEqual({
      ok: true,
      data: { items: [], backfillEnabled: true },
    });
    expect(backfill.isEnabled).toHaveBeenCalled();
    expect(ingestion.listJobStates).toHaveBeenCalledWith({
      includeBackfill: true,
    });
  });

  it.each([
    ["startBackfill", "start", "RUNNING"],
    ["stopBackfill", "stop", "STOPPED"],
  ] as const)(
    "%s passes the admin and correlation id and returns the job state",
    async (method, serviceMethod, runState) => {
      const { controller, backfill } = build();
      expect(await controller[method](req)).toEqual({
        ok: true,
        data: { runState },
      });
      expect(backfill[serviceMethod]).toHaveBeenCalledWith({
        actorId: "admin-1",
        correlationId: "corr-1",
      });
    },
  );
});
