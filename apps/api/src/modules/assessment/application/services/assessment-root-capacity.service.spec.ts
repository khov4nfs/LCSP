import { expect, it, jest } from "@jest/globals";
import {
  rootCapacityPolicySchema,
  ROOT_CAPACITY_ID,
} from "@lcsp/contracts/assessment-domain";
import type { AssessmentRootCapacity } from "@prisma/client";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AssessmentRootCapacityService } from "./assessment-root-capacity.service.js";

it.each([false, true])(
  "keeps durable policy readable with an invalid later seed (legacy=%s)",
  async (legacy) => {
    const previous = process.env.LCSP_ROOT_CAPACITY_POLICY;
    const policy = rootCapacityPolicySchema.parse(
      legacy
        ? {
            memoryHeadroomBytes: 2 * 1024 ** 3,
            rootMemoryReserveBytes: 2 * 1024 ** 3,
          }
        : {},
    );
    const row = {
      id: ROOT_CAPACITY_ID,
      version: 7,
      hostId: null,
      incarnationId: null,
      policy,
    } as unknown as AssessmentRootCapacity;
    const update = jest.fn();
    const tx = {
      assessmentRootCapacity: {
        findUnique: jest.fn(() => Promise.resolve(row)),
        update,
      },
      $queryRaw: jest.fn(() => Promise.resolve([row])),
    };
    const prisma = {
      $transaction: async (work: (value: typeof tx) => Promise<unknown>) =>
        work(tx),
    };
    try {
      // Seed configuration cannot replace an already persisted policy or prevent reading it.
      process.env.LCSP_ROOT_CAPACITY_POLICY =
        "invalid seed must not override durable authority";
      const service = new AssessmentRootCapacityService(
        prisma as unknown as PrismaService,
      );
      await expect(service.registration()).resolves.toMatchObject({
        version: 7,
      });
      expect(update).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.LCSP_ROOT_CAPACITY_POLICY;
      else process.env.LCSP_ROOT_CAPACITY_POLICY = previous;
    }
  },
);
