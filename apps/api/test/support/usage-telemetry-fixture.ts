import type { Prisma } from "@prisma/client";
import {
  createUsageTelemetry,
  type TelemetryCreate,
} from "../../src/modules/billing/infrastructure/persistence/prisma-usage-telemetry.js";
// Reuse the real persistence boundary: fixtures cannot accidentally seed a paid settlement.
export function createTelemetryFixture(
  db: Pick<Prisma.TransactionClient, "modelUsageReceipt">,
  input: { data: TelemetryCreate },
) {
  return createUsageTelemetry(db, input.data);
}
export async function createTelemetryFixtures(
  db: Pick<Prisma.TransactionClient, "modelUsageReceipt">,
  input: { data: TelemetryCreate[] },
) {
  for (const data of input.data) await createUsageTelemetry(db, data);
}
