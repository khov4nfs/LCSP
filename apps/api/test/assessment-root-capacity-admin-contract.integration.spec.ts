import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import {
  ROOT_CAPACITY_ERROR_CODES,
  rootCapacityControlResultSchema,
  rootCapacityPolicySchema,
  rootCapacityStatusSchema,
} from "@lcsp/contracts/assessment-domain";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import type { PrismaService } from "../src/infrastructure/prisma/prisma.service.js";
import { AssessmentRootCapacityService } from "../src/modules/assessment/application/services/assessment-root-capacity.service.js";

const url = process.env.LCSP_TEST_CAPACITY_DATABASE_URL;
const integration = url ? describe : describe.skip;

/**
 * Pins the Admin web contract: what the real service returns (after JSON
 * serialization, as the HTTP layer does) must satisfy the shared schemas the
 * web BFF validates, and a stale version must surface as a conflict.
 */
integration("Admin capacity status/control web contract", () => {
  let prisma: PrismaClient;
  let service: AssessmentRootCapacityService;

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      !["127.0.0.1", "localhost"].includes(target.hostname) ||
      !target.pathname.includes("lcsp364_capacity")
    ) {
      throw new Error(
        "Dedicated local lcsp364_capacity disposable database required",
      );
    }
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url! }),
    });
    await prisma.$connect();
    service = new AssessmentRootCapacityService(prisma as PrismaService);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const wire = <T>(value: T) => JSON.parse(JSON.stringify(value)) as unknown;

  it("returns a status the web contract accepts, before and after an audited change", async () => {
    const before = rootCapacityStatusSchema.parse(wire(await service.status()));
    // Counts must reconcile whatever state a shared database is in.
    expect(before.reservations).toHaveLength(before.active);
    expect(before.reservationsTruncated).toBe(false);
    expect(before.available).toBe(
      Math.max(0, before.effective - before.active),
    );
    expect(before.drainingSlots).toBe(
      Math.max(0, before.active - before.effective),
    );
    if (!before.controllerHealthy) expect(before.effective).toBe(0);

    const policy = rootCapacityPolicySchema.parse({
      ...before.policy,
      manualOverride: before.policy.maximum,
    });
    const result = rootCapacityControlResultSchema.parse(
      wire(
        await service.control(
          {
            expectedVersion: before.version,
            reason: "Admin web contract verification",
            policy,
          },
          "usr_contract_admin",
        ),
      ),
    );
    expect(result.version).toBe(before.version + 1);
    expect(result.desired).toBe(before.policy.maximum);

    const after = rootCapacityStatusSchema.parse(wire(await service.status()));
    expect(after.version).toBe(result.version);
    expect(after.desired).toBe(before.policy.maximum);
    expect(after.history[0]).toMatchObject({
      version: result.version,
      desired: before.policy.maximum,
      actorId: "usr_contract_admin",
      operatorReason: "Admin web contract verification",
    });
  });

  it("rejects a change made against a superseded version as a conflict", async () => {
    const current = rootCapacityStatusSchema.parse(
      wire(await service.status()),
    );
    await expect(
      service.control(
        {
          expectedVersion: current.version - 1,
          reason: "Stale operator change",
          policy: current.policy,
        },
        "usr_contract_admin",
      ),
    ).rejects.toMatchObject({
      response: { problem: { code: ROOT_CAPACITY_ERROR_CODES.conflict } },
    });
  });
});
