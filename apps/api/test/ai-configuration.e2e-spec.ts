import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  AI_PROTOCOLS,
  aiConfigurationViewSchema,
  AI_CONFIGURATION_ID,
} from "@lcsp/contracts/shared";
import {
  MODEL_USAGE_DEBIT_MODES,
  MODEL_PRICING_SCOPES,
  TOKEN_BUCKET_POLICIES,
  type CreateModelTariffSnapshotResponse,
} from "@lcsp/contracts/billing";
import { AppModule } from "../src/app.module.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "./support/auth-workspace-test-helpers.js";
import { httpRequest, successBody } from "./support/http.js";

describe("Admin AI configuration (dedicated PostgreSQL HTTP)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let admin: string;
  let customer: string;
  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.MODEL_USAGE_DEBIT = MODEL_USAGE_DEBIT_MODES.OFF;
    process.env.AI_CONFIGURATION_ENCRYPTION_KEY = "c".repeat(64);
    await ensureMigratedSchema();
    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();
    await prisma.$executeRaw`DELETE FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID}`;
    // The test-target guard has already rejected application databases; reset immutable tariff fixtures with TRUNCATE only here.
    await prisma.$executeRawUnsafe(
      'TRUNCATE TABLE "CustomerModelTariffAssignment", "CustomerModelTariffSnapshot" CASCADE',
    );
    await resetAuthWorkspaceDatabase(prisma);
    await seedAuthWorkspaceFixture(prisma);
    const module = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    const signIn = async (email: string, password: string) =>
      successBody<{ session_token: string }>(
        await httpRequest(app).post("/auth/sign-in").send({ email, password }),
      ).session_token;
    admin = await signIn("nomembership@acme.test", "NoMembership123!");
    customer = await signIn("manager@acme.test", "CorrectHorseBatteryStaple!");
  });
  afterAll(async () => {
    await app?.close();
    if (prisma) {
      // The dedicated-test guard already ran; do not leak a fake managed allowlist into subsequent billing suites.
      await prisma.$executeRaw`DELETE FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID}`;
      await prisma.$executeRawUnsafe(
        'TRUNCATE TABLE "CustomerModelTariffAssignment", "CustomerModelTariffSnapshot" CASCADE',
      );
      await prisma.$disconnect();
    }
  });
  it("enforces Admin/worker boundaries and persists only encrypted provider credentials", async () => {
    const api = httpRequest(app);
    const path = "/admin/ai-configuration";
    expect((await api.get(path)).status).toBe(401);
    expect(
      (await api.get(path).set("Authorization", `Bearer ${customer}`)).status,
    ).toBe(403);
    expect(
      (await api.put(path).set("Authorization", `Bearer ${customer}`).send({}))
        .status,
    ).toBe(403);
    const input = {
      version: 0,
      connections: [
        {
          id: "test-provider",
          name: "Test provider",
          protocol: AI_PROTOCOLS.anthropic,
          baseUrl: "https://api.anthropic.com",
          enabled: true,
          apiKey: "test-secret-never-returned-to-admin",
        },
      ],
      models: [
        {
          id: "test-model",
          name: "Test model",
          connectionId: "test-provider",
          model: "test-model-id",
          enabled: true,
          contextWindowTokens: 1000000,
          maxOutputTokens: 65536,
          streaming: true,
        },
      ],
      roles: { default: "test-model" },
    };
    const saved = await api
      .put(path)
      .set("Authorization", `Bearer ${admin}`)
      .send(input);
    expect(saved.status).toBe(200);
    const view = aiConfigurationViewSchema.parse(successBody(saved));
    expect(view.version).toBe(1);
    expect(view.connections[0].hasApiKey).toBe(true);
    expect(JSON.stringify(saved.body)).not.toContain(
      input.connections[0].apiKey,
    );
    const stored = await prisma.$queryRaw<
      Array<{ data: unknown }>
    >`SELECT data FROM "AiConfiguration" WHERE id=${AI_CONFIGURATION_ID}`;
    expect(JSON.stringify(stored)).not.toContain(input.connections[0].apiKey);
    expect(
      (await api.put(path).set("Authorization", `Bearer ${admin}`).send(input))
        .status,
    ).toBe(409);
    expect(
      (
        await api
          .get("/internal/ai-configuration")
          .set("Authorization", `Bearer ${admin}`)
      ).status,
    ).toBe(401);
    const runtime = await api
      .get("/internal/ai-configuration")
      .set("X-Worker-Api-Key", process.env.WORKER_API_KEY!);
    expect(runtime.status).toBe(200);
    expect(runtime.headers["cache-control"]).toBe("no-store");
    expect(
      successBody<{ connections: Array<{ apiKey: string }> }>(runtime)
        .connections[0].apiKey,
    ).toBe(input.connections[0].apiKey);
    const invalid = await api
      .put(path)
      .set("Authorization", `Bearer ${admin}`)
      .send({
        ...input,
        version: 1,
        connections: [{ ...input.connections[0], baseUrl: "http://127.0.0.1" }],
      });
    expect(invalid.status).toBe(400);
  });
  it("uses DB time for immediate price replacement and keeps lost-response replay stable", async () => {
    const api = httpRequest(app);
    const path = "/admin/billing/model-pricing/snapshots";
    const base = {
      scope: MODEL_PRICING_SCOPES.globalDefault,
      inputMicrocreditsPerMillion: "3000000",
      outputMicrocreditsPerMillion: "15000000",
      reasoningPolicy: TOKEN_BUCKET_POLICIES.includedInOutput,
      auditReason: "Immediate price HTTP test",
      idempotencyKey: "ai-price-initial",
      // The required placeholder is ignored in immediate mode; DB time supplies the boundary.
      effectiveFrom: "1970-01-01T00:00:00.000Z",
      applyImmediately: true,
    };
    const created = await api
      .post(path)
      .set("Authorization", `Bearer ${admin}`)
      .send(base);
    expect(created.status).toBe(201);
    const old = successBody<CreateModelTariffSnapshotResponse>(created);
    const next = {
      ...base,
      inputMicrocreditsPerMillion: "4000000",
      idempotencyKey: "ai-price-immediate",
      effectiveFrom: "1970-01-01T00:00:00.000Z",
      applyImmediately: true,
      replacesAssignmentId: old.assignment.id,
    };
    const replaced = await api
      .post(path)
      .set("Authorization", `Bearer ${admin}`)
      .send(next);
    expect(replaced.status).toBe(201);
    const result = successBody<CreateModelTariffSnapshotResponse>(replaced);
    expect(Date.parse(result.assignment.effectiveFrom)).toBeGreaterThan(
      Date.now() - 30000,
    );
    const replay = successBody<CreateModelTariffSnapshotResponse>(
      await api.post(path).set("Authorization", `Bearer ${admin}`).send(next),
    );
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.assignment.effectiveFrom).toBe(
      result.assignment.effectiveFrom,
    );
    const previous =
      await prisma.customerModelTariffAssignment.findUniqueOrThrow({
        where: { id: old.assignment.id },
      });
    expect(previous.effectiveTo?.toISOString()).toBe(
      result.assignment.effectiveFrom,
    );
  });
});
