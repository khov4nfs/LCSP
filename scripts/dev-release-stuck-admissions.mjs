import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "dotenv";
import { assertLocalDatabase } from "./dev-grant-credit.mjs";

const UNRESOLVED_STATES = ["IN_FLIGHT", "DISPATCH_UNKNOWN", "OUTCOME_UNKNOWN"];
const DEFAULT_STALE_MINUTES = 2;

/**
 * Business purpose: Free the single per-wallet billable-call slot in a LOCAL development database
 * when a worker restart or crash left an admission unresolved, so new agent runs are not rejected
 * with BILLING_WALLET_CONCURRENCY_LIMIT_EXCEEDED.
 * Business rules:
 * - Local databases only; production uses provider-log evidence and admin reconciliation instead.
 * - Only admissions still unresolved (IN_FLIGHT, DISPATCH_UNKNOWN, OUTCOME_UNKNOWN), never settled,
 *   and not updated for the stale window are released; a live call that is still progressing is kept.
 * - Released admissions become CONFIRMED_NO_USAGE with zero exposure and their open reconciliation
 *   case is closed in the same transaction; nothing is charged to the wallet.
 * Execution flow:
 * 1. Select stale unresolved admissions older than the window.
 * 2. In one transaction update the admissions and close their open reconciliation cases.
 * 3. Return the released admission ids.
 * Failure cases:
 * - A remote database aborts before connecting; a transaction error leaves every row unchanged.
 * Side effects:
 * - Updates admission and reconciliation-case rows only; no ledger entry, no audit event.
 */
export async function releaseStuckAdmissions({
  prisma,
  staleMinutes = DEFAULT_STALE_MINUTES,
  now = new Date(),
}) {
  const cutoff = new Date(now.getTime() - staleMinutes * 60_000);
  const stuck = await prisma.billableInvocationAdmission.findMany({
    where: {
      state: { in: UNRESOLVED_STATES },
      settledAt: null,
      updatedAt: { lt: cutoff },
    },
    select: { id: true, state: true, consumedAt: true },
  });
  if (stuck.length === 0) return { released: [] };

  const ids = stuck.map((admission) => admission.id);
  await prisma.$transaction([
    prisma.billableInvocationAdmission.updateMany({
      where: { id: { in: ids }, state: { in: UNRESOLVED_STATES } },
      data: {
        state: "CONFIRMED_NO_USAGE",
        maximumExposureMicrocredits: 0n,
        version: { increment: 1 },
      },
    }),
    // Preserve the local-only cleanup behavior while merging closure metadata onto the invocation itself.
    prisma.$executeRaw`UPDATE "BillableInvocationAdmission"
      SET "reconciliationState"='CONFIRMED_NO_USAGE', "reconciliationUpdatedAt"=${now},
      "reconciliationData"="reconciliationData" || ${JSON.stringify({ state: "CONFIRMED_NO_USAGE", resolvedAt: now.toISOString(), resolvedBy: "dev-release-stuck-admissions", auditRationale: "Local development: orphaned in-flight call released.", updatedAt: now.toISOString() })}::jsonb
      WHERE "reconciliationState"='OPEN' AND id=ANY(${ids}::text[])`,
  ]);
  return {
    released: stuck.map((admission) => ({
      id: admission.id,
      was: admission.state,
    })),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const repoRoot = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
  );
  const envFile = path.join(repoRoot, ".env");
  const fileEnv = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
  for (const [key, value] of Object.entries(fileEnv)) {
    process.env[key] ??= value;
  }
  assertLocalDatabase(process.env.DATABASE_URL);

  const require = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  );
  const { PrismaService } = await import(
    pathToFileURL(require.resolve("@lcsp/api/operations")).href
  );
  const prisma = new PrismaService();
  try {
    const minutes = process.argv[2] ? Number(process.argv[2]) : undefined;
    console.log(
      JSON.stringify(
        await releaseStuckAdmissions({ prisma, staleMinutes: minutes }),
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}
