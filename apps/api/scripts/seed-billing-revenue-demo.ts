import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { z } from "zod";
import {
  PrismaClient,
  BillingOrderStatus,
  PaymentReconciliationStatus,
  PaymentReconciliationReason,
  CreditLedgerSource,
} from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  BILLING_PAYMENT_PROVIDERS,
  CREDIT_LEDGER_SOURCES,
  PREPAID_BILLING_CONFIG,
} from "@lcsp/contracts/billing";

const prefix = "demo-billing-ui-";
const paymentPrefix = "DEMO-BILLING-UI-";
const fixtureSchema = z.object({
  users: z
    .array(
      z.object({
        index: z.number().int().min(0).max(5),
        name: z.string().startsWith("Demo · "),
        email: z.email().endsWith("@lcsp.local"),
      }),
    )
    .length(6),
  payments: z
    .array(
      z.object({
        number: z.number().int().positive(),
        userIndex: z.number().int().min(0).max(5),
        daysAgo: z.number().int().min(0).max(89),
        status: z.enum(PaymentReconciliationStatus),
        reason: z.enum(PaymentReconciliationReason).nullable(),
        orderStatus: z.enum(BillingOrderStatus).nullable(),
        orderAmountVnd: z.string().regex(/^\d+$/),
        receivedAmountVnd: z.string().regex(/^\d+$/),
      }),
    )
    .length(60),
});

/**
 * Business purpose: Populate the local Billing and Revenue UI with clearly isolated payment scenarios and matching demo-wallet accounting.
 * Business rules:
 * - Refuse every target except loopback public-schema lcsp_local on port 5432; never modify existing users or demo decisions.
 * - The seeded top-up rate follows the current prepaid contract, with one ledger entry per credited demo order.
 * - Demo accounts cannot sign in and no webhook, provider request or broker event is dispatched.
 * Execution flow:
 * 1. Validate the target and fixture before connecting, then verify the actual database name.
 * 2. Skip a complete existing dataset or reject a partial namespace to preserve edits.
 * 3. Create isolated owners, payments, orders, wallets and matching credit ledger entries atomically.
 * Failure cases:
 * - Wrong target, namespace collisions, invalid fixture or transaction errors stop without overwriting existing data.
 * Side effects:
 * - Creates only local Demo-prefixed test entities; existing balances, production data and external services remain untouched.
 */
async function main() {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const env = { ...parse(readFileSync(resolve(root, ".env"))), ...process.env };
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const target = new URL(env.DATABASE_URL);
  if (
    !["localhost", "127.0.0.1"].includes(target.hostname) ||
    target.pathname !== "/lcsp_local" ||
    (target.port && target.port !== "5432") ||
    (target.searchParams.has("schema") &&
      target.searchParams.get("schema") !== "public")
  )
    throw new Error("Seed requires loopback lcsp_local:5432 public schema");
  const fixture = fixtureSchema.parse(
    JSON.parse(
      readFileSync(
        resolve(
          root,
          "apps/web/src/public/assets/mocks/billing-revenue-local-seed.json",
        ),
        "utf8",
      ),
    ),
  );
  if (
    new Set(fixture.users.map((user) => user.index)).size !== 6 ||
    new Set(fixture.payments.map((payment) => payment.number)).size !== 60
  )
    throw new Error("Demo identities must be unique");
  const prisma = new PrismaClient({ adapter: new PrismaPg(env.DATABASE_URL) });
  try {
    const database = await prisma.$queryRaw<
      Array<{ name: string }>
    >`SELECT current_database() AS name`;
    if (database[0]?.name !== "lcsp_local")
      throw new Error("Connected database is not lcsp_local");
    const result = await prisma.$transaction(
      async (tx) => {
        const existing = await tx.paymentTransaction.count({
          where: { providerTransactionId: { startsWith: paymentPrefix } },
        });
        if (existing === 60) return { created: false, payments: existing };
        const namespaceUsers = await tx.user.count({
          where: {
            OR: [
              { id: { startsWith: prefix } },
              { email: { startsWith: "billing-ui-demo-" } },
            ],
          },
        });
        if (existing || namespaceUsers)
          throw new Error(
            "Partial demo namespace exists; stopped to preserve existing edits",
          );
        const balances = new Map<number, bigint>(
          fixture.users.map((user) => [user.index, BigInt(0)]),
        );
        for (const payment of fixture.payments)
          if (payment.orderStatus === BillingOrderStatus.CREDITED)
            balances.set(
              payment.userIndex,
              balances.get(payment.userIndex)! +
                BigInt(payment.orderAmountVnd) *
                  BigInt(PREPAID_BILLING_CONFIG.creditUnitsPerVnd),
            );
        for (const user of fixture.users) {
          const userId = `${prefix}user-${user.index + 1}`;
          await tx.user.create({
            data: {
              id: userId,
              email: user.email,
              displayName: user.name,
              passwordHash: randomBytes(48).toString("hex"),
              emailVerified: false,
              failedLoginCount: 0,
            },
          });
          const credits = balances.get(user.index)!;
          await tx.billingWallet.create({
            data: {
              id: `${prefix}wallet-${user.index + 1}`,
              userId,
              availableCredits: credits,
              reservedCredits: BigInt(0),
              balanceMicrocredits: credits * BigInt(1000000),
              accountingUnitVersion: 2,
            },
          });
        }
        const now = new Date();
        const today = Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
        );
        for (const payment of fixture.payments) {
          const suffix = String(payment.number).padStart(3, "0");
          const userId = `${prefix}user-${payment.userIndex + 1}`;
          // Every seeded timestamp is in the past; thirty records always fall within the current UTC day.
          const receivedAt =
            payment.daysAgo === 0
              ? new Date(
                  today +
                    Math.floor(
                      ((now.getTime() - today) *
                        (((payment.number - 1) % 30) + 1)) /
                        31,
                    ),
                )
              : new Date(
                  today -
                    payment.daysAgo * 86400000 +
                    (8 + (payment.number % 10)) * 3600000,
                );
          const processedAt = new Date(
            Math.min(now.getTime(), receivedAt.getTime() + 1000),
          );
          const orderId = payment.orderStatus
            ? `${prefix}order-${suffix}`
            : null;
          const credits =
            BigInt(payment.orderAmountVnd) *
            BigInt(PREPAID_BILLING_CONFIG.creditUnitsPerVnd);
          if (orderId && payment.orderStatus)
            await tx.billingOrder.create({
              data: {
                id: orderId,
                userId,
                paymentCode: `DEMO-UI-${suffix}`,
                idempotencyKey: `${prefix}order-${suffix}`,
                status: payment.orderStatus,
                amountMinorUnits: BigInt(payment.orderAmountVnd),
                creditUnits: credits,
                createdAt:
                  payment.orderStatus === BillingOrderStatus.EXPIRED
                    ? new Date(receivedAt.getTime() - 2 * 86400000)
                    : receivedAt,
                expiresAt: new Date(
                  receivedAt.getTime() +
                    (payment.orderStatus === BillingOrderStatus.EXPIRED
                      ? -1
                      : 24 * 3600000),
                ),
                creditedAt:
                  payment.orderStatus === BillingOrderStatus.CREDITED
                    ? processedAt
                    : null,
              },
            });
          await tx.paymentTransaction.create({
            data: {
              id: `${prefix}payment-${suffix}`,
              provider: BILLING_PAYMENT_PROVIDERS.sepay,
              providerTransactionId: `${paymentPrefix}${suffix}`,
              amountMinorUnits: BigInt(payment.receivedAmountVnd),
              reconciliationStatus: payment.status,
              reconciliationReason: payment.reason,
              userId:
                payment.status === PaymentReconciliationStatus.UNMATCHED
                  ? null
                  : userId,
              billingOrderId: orderId,
              receivedAt,
              reconciledAt:
                payment.status === PaymentReconciliationStatus.NEEDS_REVIEW
                  ? null
                  : processedAt,
              processingComplete: true,
              sanitizedPayload: { demo: true, seed: "billing-revenue-ui" },
            },
          });
          if (orderId && payment.orderStatus === BillingOrderStatus.CREDITED)
            await tx.creditLedgerEntry.create({
              data: {
                id: `${prefix}ledger-${suffix}`,
                userId,
                walletId: `${prefix}wallet-${payment.userIndex + 1}`,
                billingOrderId: orderId,
                idempotencyKey: `${prefix}credit-${suffix}`,
                source: CREDIT_LEDGER_SOURCES.BILLING_ORDER_CREDIT,
                ledgerSource: CreditLedgerSource.BILLING_ORDER_CREDIT,
                referenceId: orderId,
                deltaCredits: credits,
                deltaMicrocredits: credits * BigInt(1000000),
                accountingUnitVersion: 2,
                requestFingerprint: createHash("sha256")
                  .update(`${orderId}:${credits}`)
                  .digest("hex"),
                createdAt: processedAt,
              },
            });
        }
        return { created: true, payments: fixture.payments.length };
      },
      { timeout: 30000 },
    );
    const statuses = await prisma.paymentTransaction.groupBy({
      by: ["reconciliationStatus"],
      where: { providerTransactionId: { startsWith: paymentPrefix } },
      _count: true,
    });
    const wallets = await prisma.billingWallet.findMany({
      where: { id: { startsWith: prefix } },
      select: {
        balanceMicrocredits: true,
        ledgerEntries: { select: { deltaMicrocredits: true } },
      },
    });
    const walletsBalanced = wallets.every(
      (wallet) =>
        wallet.balanceMicrocredits ===
        wallet.ledgerEntries.reduce(
          (sum, entry) => sum + (entry.deltaMicrocredits ?? BigInt(0)),
          BigInt(0),
        ),
    );
    if (!walletsBalanced)
      throw new Error("Demo wallet/ledger verification failed");
    console.log(
      JSON.stringify(
        { database: "lcsp_local", ...result, walletsBalanced, statuses },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Local demo seed failed",
  );
  process.exitCode = 1;
});
