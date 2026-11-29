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
  operationalAssumptions: {
    providerPriceSource: "LOCAL_DEV_PLACEHOLDER",
    notes: "Seeded by scripts/dev-seed-model-pricing.mjs for local development only.",
  },
});

/**
 * Business purpose: Give a local development database one active model tariff so billable agent
 * calls pass billing admission instead of failing with MODEL_PRICING_NO_COVERAGE.
 * Business rules:
 * - Local databases only; a non-loopback DATABASE_URL aborts before any connection is made.
 * - The tariff goes through the real create-draft and publish-draft handlers, so scope
 *   normalization, rate completeness, the canonical request fingerprint, the immutable snapshot,
 *   the assignment interval and the audit event follow production rules.
 * - It never overwrites pricing: when any tariff snapshot already exists nothing is written.
 * - One GLOBAL_DEFAULT tariff covers every provider/model; an actor must be an ACTIVE ADMIN.
 * Execution flow:
 * 1. Skip when a tariff snapshot already exists; resolve the ADMIN actor (argument or first admin).
 * 2. Create the DRAFT with the placeholder rates.
 * 3. Publish it with the canonical fingerprint, effective from a few minutes in the past.
 * Failure cases:
 * - No active admin, handler validation failure or fingerprint mismatch aborts with the thrown error;
 *   the repository transaction leaves no snapshot or assignment behind.
 * Side effects:
 * - Writes one draft, one snapshot, one assignment and audit events.
 */
export async function seedDevModelPricing({
  prisma,
  createHandler,
  publishHandler,
  CreateCommand,
  PublishCommand,
  computeFingerprint,
  fingerprintAction,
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
  const draft = await createHandler.execute(
    new CreateCommand({ ...DEV_PRICING, actorId: actor.id, correlationId }),
  );

  const effectiveFrom = new Date(now - 5 * 60_000).toISOString();
  const auditReason = "Local development placeholder tariff";
  const requestFingerprint = computeFingerprint({
    action: fingerprintAction,
    draftId: draft.id,
    expectedDraftVersion: draft.version,
    scope: draft.scope,
    provider: draft.provider,
    resolvedModel: draft.resolvedModel,
    effectiveFrom,
    effectiveTo: null,
    auditReason,
    rates: draft,
  });
  const published = await publishHandler.execute(
    new PublishCommand({
      draftId: draft.id,
      idempotencyKey: `DEV-LOCAL-PRICING:${draft.id}`,
      requestFingerprint,
      auditReason,
      expectedDraftVersion: draft.version,
      effectiveFrom,
      effectiveTo: null,
      actorId: actor.id,
      correlationId,
    }),
  );
  return {
    seeded: true,
    draftId: draft.id,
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
          createHandler: new ops.CreateModelTariffDraftHandler(
            repo,
            allowlist,
            calculator,
          ),
          publishHandler: new ops.PublishModelTariffDraftHandler(repo),
          CreateCommand: ops.CreateModelTariffDraftCommand,
          PublishCommand: ops.PublishModelTariffDraftCommand,
          computeFingerprint: ops.computeModelPricingRequestFingerprint,
          fingerprintAction: ops.MODEL_PRICING_FINGERPRINT_ACTIONS.publishDraft,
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
