import assert from "node:assert/strict";
import test from "node:test";
import { findUnitTestIsolationViolations } from "./check-unit-test-isolation.mjs";

test("allows mocked pure unit spec", () => {
  const violations = findUnitTestIsolationViolations(
    "apps/api/src/modules/auth/auth.service.spec.ts",
    `import { Test } from "@nestjs/testing";
const prismaMock = { user: { findUnique: jest.fn() } };`,
  );
  assert.deepEqual(violations, []);
});

test("rejects direct PrismaClient/Pool/ensure-test-postgres in pure unit spec", () => {
  const violations = findUnitTestIsolationViolations(
    "apps/api/src/modules/billing/billing.service.spec.ts",
    `import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });`,
  );
  assert.equal(violations.length, 2);
  assert.equal(violations[0].line, 2);
  assert.equal(violations[1].line, 3);
});

test("allows real DB connections in *.postgres.spec.ts and *.integration.spec.ts", () => {
  const postgresViolations = findUnitTestIsolationViolations(
    "apps/api/src/modules/audit/export-audit-trail.postgres.spec.ts",
    `const prisma = new PrismaClient();`,
  );
  const integrationViolations = findUnitTestIsolationViolations(
    "apps/api/src/modules/legal-source/legal-source.integration.spec.ts",
    `const pool = new Pool({});`,
  );
  assert.deepEqual(postgresViolations, []);
  assert.deepEqual(integrationViolations, []);
});
