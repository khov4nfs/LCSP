import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "dotenv";
import { assertLocalDatabase } from "./dev-grant-credit.mjs";

/** Placeholder development rates (microcredits per 1M tokens); not production pricing. */
export const DEV_PRICING = Object.freeze({
  scope: "GLOBAL_DEFAULT",
  inputMicrocreditsPerMillion: "3000000",
  outputMicrocreditsPerMillion: "15000000",
  reasoningPolicy: "USE_OUTPUT_RATE",
  cachedInputPolicy: "SEPARATE_RATE",
  cachedInputMicrocreditsPerMillion: "300000",
  cacheWritePolicy: "SEPARATE_RATE",
  cacheWriteMicrocreditsPerMillion: "3750000",

});

/**
 * Business purpose: Give a local development database one active model tariff so billable agent
 * calls pass billing admission instead of failing with MODEL_PRICING_NO_COVERAGE.
 * Business rules:
 * - Local databases only; a non-loopback DATABASE_URL aborts before any connection is made.
 * - The tariff goes through the real direct-snapshot handler, so scope
 *   normalization, rate completeness, the canonical request fingerprint, the immutable snapshot,
 *   the assignment interval and the audit event follow production rules.
 * - It never overwrites pricing: when any tariff snapshot already exists nothing is written.
 * - One GLOBAL_DEFAULT tariff covers every provider/model; an actor must be an ACTIVE ADMIN.
 * Execution flow:
 * 1. Skip existing tariffs and resolve the ADMIN actor.
 * 2. Create an immutable snapshot and assignment together with a stable idempotency key.
 * Failure cases:
 * - No active admin, handler validation failure or fingerprint mismatch aborts with the thrown error;
 *   the repository transaction leaves no snapshot or assignment behind.
 * Side effects:
 * - Writes one snapshot, one assignment and audit event; no draft row.
 */
export async function seedDevModelPricing({
  prisma,
  createHandler,
  CreateCommand,
  actorEmailOrId,
  now = Date.now(),
}) {
  if ((await prisma.customerModelTariffSnapshot.count()) > 0) {
    return { seeded: false, reason: "A model tariff already exists; nothing changed." };
  }

  const actor = await prisma.user.findFirst({
    where: {
      role: "ADMIN",
      accessStatus: "ACTIVE",
      ...(actorEmailOrId
        ? actorEmailOrId.includes("@")
          ? { email: actorEmailOrId }
          : { id: actorEmailOrId }
        : {}),
    },
    orderBy: { createdAt: "asc" },
  });
  if (!actor) throw new Error("No active ADMIN user found to author the tariff.");

  const correlationId = `dev-seed-pricing-${now}`;
  // The repository rejects any interval that starts before database time, so start a few seconds ahead.
  const effectiveFrom = new Date(now + 5_000).toISOString();
  // Direct creation owns the fingerprint and atomically publishes the price; no transient draft can be orphaned.
  const published = await createHandler.execute(new CreateCommand({
    ...DEV_PRICING, actorId: actor.id, correlationId,
    idempotencyKey: "DEV-LOCAL-PRICING:GLOBAL_DEFAULT",
    auditReason: "Local development placeholder tariff", effectiveFrom, effectiveTo: null,
  }));
  return {
    seeded: true,
    snapshotId: published.snapshot.id,
    assignmentId: published.assignment.id,
    scope: published.snapshot.scope,
    effectiveFrom,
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
  const ops = await import(
    pathToFileURL(require.resolve("@lcsp/api/operations")).href
  );
  const prisma = new ops.PrismaService();
  try {
    const allowlist = new ops.RuntimeModelAllowlistService();
    const calculator = new ops.ModelPricingCalculatorService(allowlist);
    const repo = new ops.PrismaModelPricingRepository(
      prisma,
      new ops.AuditWriterService(prisma),
      allowlist,
      calculator,
    );
    console.log(
      JSON.stringify(
        await seedDevModelPricing({
          prisma,
          createHandler: new ops.CreateModelTariffSnapshotHandler(repo, allowlist, calculator),
          CreateCommand: ops.CreateModelTariffSnapshotCommand,
          actorEmailOrId: process.argv[2],
        }),
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}
