// Keep local presentation manifests separate from the previously seeded production cohort.
const REPORT_DIR =
  process.env.LCSP_PRESENTATION_REPORT_DIR ?? "reports/presentation-activity";
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
// Use only the existing synthetic manifest; unique keys reject repeated exception inserts atomically.
const root = process.cwd();
process.loadEnvFile(root + "/.env");
const ops = await import(root + "/apps/api/dist/src/operations.js");
const p = new ops.PrismaService();
const manifest = JSON.parse(
  readFileSync(`${REPORT_DIR}/manifest.json`, "utf8"),
);
const orders = [],
  payments = [],
  now = new Date();
try {
  await p.$transaction(
    async (tx) => {
      for (const [i, userId] of manifest.ids.users.entries()) {
        // Keep the presentation predominantly successful: one pending, one expired and two review scenarios.
        for (const kind of ["pending", "expired", "review"].filter((kind) =>
          kind === "review" ? i < 2 : i === 0,
        )) {
          const id = randomUUID(),
            createdAt = new Date(
              now.getTime() -
                (kind === "pending" ? 20 : kind === "expired" ? 2880 : 360) *
                  60000,
            ),
            review = kind === "review",
            amount = BigInt([100000, 200000, 500000][i % 3]);
          const order = {
            id,
            userId,
            paymentCode:
              "LCSP" + id.replaceAll("-", "").slice(0, 12).toUpperCase(),
            idempotencyKey: `${manifest.source}:exception:${i}:${kind}`,
            status: review
              ? "PENDING_RECONCILIATION"
              : kind === "pending"
                ? "PENDING_PAYMENT"
                : "EXPIRED",
            amountMinorUnits: amount,
            creditUnits: amount,
            createdAt,
            updatedAt: createdAt,
            expiresAt: new Date(createdAt.getTime() + 1800000),
          };
          await tx.billingOrder.create({ data: order });
          orders.push(id);
          if (review) {
            const under = i % 2 === 0,
              paymentId = randomUUID();
            await tx.paymentTransaction.create({
              data: {
                id: paymentId,
                provider: "INTERNAL_SCENARIO",
                providerTransactionId: `${manifest.source}:exception:${i}`,
                amountMinorUnits: amount + (under ? -20000n : 50000n),
                reconciliationStatus: "AMOUNT_MISMATCH",
                reconciliationReason: under ? "UNDERPAYMENT" : "OVERPAYMENT",
                userId,
                billingOrderId: id,
                receivedAt: createdAt,
                createdAt,
                updatedAt: createdAt,
                sanitizedPayload: {
                  source: manifest.source,
                  synthetic: true,
                  bankTransferOccurred: false,
                },
                processingComplete: true,
              },
            });
            payments.push(paymentId);
          }
        }
      }
    },
    { timeout: 60000 },
  );
  manifest.ids.orders.push(...orders);
  manifest.ids.payments.push(...payments);
  manifest.summary.orders += orders.length;
  manifest.summary.payments += payments.length;
  writeFileSync(
    `${REPORT_DIR}/manifest.json`,
    JSON.stringify(manifest, null, 2),
  );
  console.log(
    JSON.stringify({
      addedOrders: orders.length,
      addedPayments: payments.length,
      creditedForExceptions: 0,
    }),
  );
} finally {
  await p.$disconnect();
}
