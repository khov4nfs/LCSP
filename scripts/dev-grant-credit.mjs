import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "dotenv";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const DEFAULT_CREDITS = 1_000_000n;
const MICROCREDITS_PER_CREDIT = 1_000_000n;
const SOURCE = "GOODWILL_CREDIT";

/** Refuses to run unless DATABASE_URL points at a loopback database. */
export function assertLocalDatabase(databaseUrl) {
  let host;
  try {
    host = new URL(databaseUrl ?? "").hostname;
  } catch {
    throw new Error("DATABASE_URL is missing or invalid.");
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `Refusing to grant dev credit: DATABASE_URL host "${host}" is not a local database.`,
    );
  }
}

/**
 * Business purpose: Give a local-development account spendable credit so billable agent work
 * (for example legal rule preparation requested by an admin) passes billing admission.
 * Business rules:
 * - Local databases only: a non-loopback DATABASE_URL aborts before any connection is made.
 * - The target must be an existing ACTIVE user; the credit lands in that user's own wallet
 *   (created on demand) and is never spread across users or platform sponsorship.
 * - Money moves only through BillingAccountingKernel.appendLedger, which owns the ledger,
 *   idempotency and wallet projection; both whole credits and microcredits are written so
 *   pre- and post-cutover wallets are both solvent.
 * Execution flow:
 * 1. Resolve the user from an id/email argument, or from the latest preparation run requester.
 * 2. Get or create the wallet and append one GOODWILL_CREDIT ledger entry under the user lock.
 * 3. Append an audit record and return the before/after balances.
 * Failure cases:
 * - Unknown/inactive user, SYSTEM-requested preparation, non-positive amount or remote database
 *   aborts with an Error and writes nothing.
 * Side effects:
 * - Writes one ledger entry, updates the wallet projection and appends one audit row.
 */
export async function grantDevCredit({
  prisma,
  transactions,
  Kernel,
  target,
  credits = DEFAULT_CREDITS,
  now = Date.now(),
}) {
  if (credits <= 0n) throw new Error("Credit amount must be positive.");

  let user;
  if (target) {
    user = await prisma.user.findFirst({
      where: target.includes("@") ? { email: target } : { id: target },
    });
  } else {
    const run = await prisma.ruleSetPreparationRun.findFirst({
      orderBy: { createdAt: "desc" },
      select: { requestedBy: true },
    });
    if (!run || run.requestedBy === "SYSTEM") {
      throw new Error(
        "No user-requested preparation run found; pass a user id or email.",
      );
    }
    user = await prisma.user.findUnique({ where: { id: run.requestedBy } });
  }
  if (!user || user.accessStatus !== "ACTIVE") {
    throw new Error("Active target user not found.");
  }

  return transactions.runForUser(user.id, async (repos) => {
    const before = await repos.wallet.getOrCreateForUser(user.id);
    const accounting = new Kernel({
      runForUser: (_id, operation) => operation(repos),
    });
    const entry = await accounting.appendLedger({
      userId: user.id,
      walletId: before.id,
      deltaCredits: credits,
      deltaMicrocredits: credits * MICROCREDITS_PER_CREDIT,
      idempotencyKey: `DEV-LOCAL-GRANT:${user.id}:${now}`,
      source: SOURCE,
      ledgerSource: SOURCE,
      referenceId: "DEV-LOCAL-GRANT",
    });
    const after = await repos.wallet.findForUser(user.id);
    const receipt = {
      userId: user.id,
      role: user.role,
      granted: credits.toString(),
      before: before.availableCredits.toString(),
      after: after.availableCredits.toString(),
      ledgerEntryId: entry.id,
    };
    await repos.audit.append({
      eventType: SOURCE,
      actorId: user.id,
      correlationId: entry.idempotencyKey,
      resourceId: before.id,
      payload: receipt,
    });
    return receipt;
  });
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

  const [target, amount] = process.argv.slice(2);
  const require = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  );
  const { PrismaService, BillingAccountingKernel, PrismaBillingTransaction } =
    await import(pathToFileURL(require.resolve("@lcsp/api/operations")).href);
  const prisma = new PrismaService();
  try {
    console.log(
      JSON.stringify(
        await grantDevCredit({
          prisma,
          transactions: new PrismaBillingTransaction(prisma),
          Kernel: BillingAccountingKernel,
          target,
          credits: amount ? BigInt(amount) : DEFAULT_CREDITS,
        }),
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}
