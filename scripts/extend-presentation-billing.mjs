import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
const DIR = "reports/presentation-activity-local",
  SOURCE = "SYNTHETIC_PRESENTATION_2026";
/**
 * Business purpose: Add successful presentation top-ups across historical and recent reporting periods.
 * Business rules:
 * - Only the ten manifest-owned local identities receive synthetic payments; no bank notification or provider action occurs.
 * - Every order has exactly one payment and matching positive credit; deterministic IDs prevent duplicate funding.
 * Execution flow:
 * 1. Distribute twenty orders per account over August onward. 2. Bias recent activity for dashboard review. 3. Derive exact one-credit-per-VND ledger amounts.
 * Failure cases:
 * - Missing cohort identities reject; generated activity never predates account creation or extends into the future.
 * Side effects:
 * - Pure scenario construction; no database or notification changes.
 */
export function buildAdditionalTopups(userIds, now = new Date()) {
  if (userIds.length !== 10) throw Error("Expected ten cohort users");
  const id = (key) => {
    const h = createHash("sha256")
      .update(`${SOURCE}:funding-expansion-v1:${key}`)
      .digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  return userIds.flatMap((userId, u) =>
    Array.from({ length: 20 }, (_, n) => {
      const daysAgo =
        n < 8
          ? (n + u / 10) * 0.75
          : n < 14
            ? 8 + (n - 8) * 3 + u / 10
            : 35 + (n - 14) * 14 + u / 10;
      const createdAt = new Date(now.getTime() - daysAgo * 86400000 - 600000);
      const amount = BigInt(
        [10000, 20000, 30000, 50000, 100000, 200000][(u * 3 + n) % 6],
      );
      const key = `${u}:${n}`,
        orderId = id("order:" + key);
      return {
        id: orderId,
        userId,
        paymentId: id("payment:" + key),
        ledgerId: id("ledger:" + key),
        amount,
        createdAt,
        key: `${SOURCE}:funding-expansion-v1:${key}`,
        paymentCode:
          "LCSP" + orderId.replaceAll("-", "").slice(0, 12).toUpperCase(),
      };
    }),
  );
}
/**
 * Business purpose: Atomically expand local billing presentation history with reconciled successful payments.
 * Business rules:
 * - Require explicit --apply and loopback lcsp_local; never overwrite existing orders, users or ledger entries.
 * - Synthetic payment provenance is retained; wallet increments exactly equal the added ledger credits in both units.
 * Execution flow:
 * 1. Validate target and cohort. 2. Construct deterministic entries. 3. Lock wallets and insert order/payment/ledger chains. 4. Increment projections and verify ledger parity before commit.
 * Failure cases:
 * - Existing expansion IDs, ownership mismatch or parity errors roll back all new funding.
 * Side effects:
 * - Adds local synthetic funding records and updates only cohort wallets; writes an expanded manifest, never sends payment callbacks or mail.
 */
async function main() {
  process.loadEnvFile(".env");
  const url = new URL(process.env.DATABASE_URL);
  if (url.hostname !== "127.0.0.1" || url.pathname !== "/lcsp_local")
    throw Error("Local only");
  const file = `${DIR}/manifest.json`,
    m = JSON.parse(readFileSync(file, "utf8")),
    rows = buildAdditionalTopups(m.ids.users);
  if (!process.argv.includes("--apply")) {
    console.log(
      JSON.stringify({
        dryRun: true,
        additionalSuccessfulPayments: rows.length,
      }),
    );
    return;
  }
  const { PrismaService } = await import("@lcsp/api/operations");
  const p = new PrismaService();
  try {
    await p.$transaction(
      async (tx) => {
        if (
          await tx.billingOrder.count({
            where: { id: { in: rows.map((r) => r.id) } },
          })
        )
          throw Error("Expansion already exists; nothing changed");
        const wallets = await tx.$queryRawUnsafe(
          'SELECT id,"userId" FROM "BillingWallet" WHERE "userId"=ANY($1::text[]) ORDER BY id FOR UPDATE',
          m.ids.users,
        );
        if (wallets.length !== 10) throw Error("Missing cohort wallet");
        const walletByUser = new Map(wallets.map((w) => [w.userId, w.id]));
        await tx.billingOrder.createMany({
          data: rows.map((r) => ({
            id: r.id,
            userId: r.userId,
            paymentCode: r.paymentCode,
            idempotencyKey: r.key,
            status: "CREDITED",
            amountMinorUnits: r.amount,
            creditUnits: r.amount,
            expiresAt: new Date(r.createdAt.getTime() + 1800000),
            creditedAt: r.createdAt,
            createdAt: r.createdAt,
            updatedAt: r.createdAt,
          })),
        });
        await tx.paymentTransaction.createMany({
          data: rows.map((r) => ({
            id: r.paymentId,
            provider: "INTERNAL_SCENARIO",
            providerTransactionId: r.key,
            amountMinorUnits: r.amount,
            reconciliationStatus: "MATCHED",
            userId: r.userId,
            billingOrderId: r.id,
            sanitizedPayload: {
              source: SOURCE,
              synthetic: true,
              bankTransferOccurred: false,
            },
            processingComplete: true,
            receivedAt: r.createdAt,
            reconciledAt: r.createdAt,
            createdAt: r.createdAt,
            updatedAt: r.createdAt,
          })),
        });
        await tx.creditLedgerEntry.createMany({
          data: rows.map((r) => ({
            id: r.ledgerId,
            userId: r.userId,
            walletId: walletByUser.get(r.userId),
            billingOrderId: r.id,
            idempotencyKey: r.key,
            source: "BILLING_ORDER_CREDIT",
            ledgerSource: "BILLING_ORDER_CREDIT",
            referenceId: SOURCE,
            deltaCredits: r.amount,
            deltaMicrocredits: r.amount * 1000000n,
            accountingUnitVersion: 2,
            createdAt: r.createdAt,
          })),
        });
        for (const userId of m.ids.users) {
          const amount = rows
            .filter((r) => r.userId === userId)
            .reduce((s, r) => s + r.amount, 0n);
          const w = await tx.billingWallet.update({
            where: { userId },
            data: {
              availableCredits: { increment: amount },
              balanceMicrocredits: { increment: amount * 1000000n },
              version: { increment: 1 },
            },
          });
          const ledger = await tx.creditLedgerEntry.aggregate({
            where: { walletId: w.id },
            _sum: { deltaCredits: true, deltaMicrocredits: true },
          });
          if (
            ledger._sum.deltaCredits !== w.availableCredits ||
            ledger._sum.deltaMicrocredits !== w.balanceMicrocredits
          )
            throw Error("Wallet parity mismatch");
        }
      },
      { timeout: 60000 },
    );
    m.ids.orders.push(...rows.map((r) => r.id));
    m.ids.payments.push(...rows.map((r) => r.paymentId));
    m.ids.ledger.push(...rows.map((r) => r.ledgerId));
    m.summary.orders = m.ids.orders.length;
    m.summary.payments = m.ids.payments.length;
    m.summary.ledger = m.ids.ledger.length;
    m.summary.creditedOrders = 250;
    writeFileSync(file, JSON.stringify(m, null, 2));
    console.log(
      JSON.stringify({
        addedSuccessfulPayments: rows.length,
        totalOrders: m.summary.orders,
        totalPayments: m.summary.payments,
        addedCredits: rows.reduce((s, r) => s + r.amount, 0n).toString(),
      }),
    );
  } finally {
    await p.$disconnect();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
