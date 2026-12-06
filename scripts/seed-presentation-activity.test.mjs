import { test } from "node:test";
import assert from "node:assert/strict";
import { buildActivity, SEED_SOURCE } from "./seed-presentation-activity.mjs";
test("synthetic cohort has deterministic identity, exact ledger parity and no future activity", () => {
  const now = new Date("2026-12-06T14:00:00Z"),
    d = buildActivity(now),
    again = buildActivity(now);
  assert.equal(d.users.length, 10);
  assert.deepEqual(
    d.users.map((x) => x.id),
    again.users.map((x) => x.id),
  );
  for (const u of d.users) {
    assert.ok(u.email.endsWith(".example"));
    const entries = d.ledger.filter((x) => x.userId === u.id);
    assert.equal(
      entries.reduce((s, x) => s + x.deltaMicrocredits, 0n),
      u.balance,
    );
    assert.equal(
      entries.reduce((s, x) => s + x.deltaCredits, 0n),
      u.balance / 1000000n,
    );
    assert.ok(u.balance >= 0n);
    assert.ok(d.orders.some((x) => x.userId === u.id));
    assert.ok(d.assessments.some((x) => x.ownerId === u.id));
  }
  for (const r of d.usage) {
    assert.ok(r.occurredAt <= now);
    assert.equal(
      r.totalTokens,
      r.inputTokens + r.cachedInputTokens + r.outputTokens,
    );
    assert.equal(r.runtimePolicyVersion, SEED_SOURCE);
    assert.equal(r.effectiveRuntimeModel.providerCallOccurred, false);
    assert.ok(d.admissions.some((a) => a.id === r.admissionId));
  }
  for (const p of d.payments) {
    assert.equal(p.provider, "INTERNAL_SCENARIO");
    assert.equal(p.sanitizedPayload.bankTransferOccurred, false);
  }
  assert.ok(d.orders.some((x) => x.createdAt.getUTCMonth() === 7));
  assert.ok(d.orders.some((x) => x.createdAt.getUTCMonth() === 11));
});

test("usage observations preserve attribution while carrying no debit authority", async () => {
  const { telemetryForSettlement } =
    await import("./seed-presentation-activity.mjs");
  const receipt = buildActivity(new Date("2026-12-06T14:00:00Z")).usage[0];
  const telemetry = telemetryForSettlement(receipt);
  assert.equal(telemetry.observedInvocationId, receipt.invocationId);
  assert.equal(telemetry.telemetryAdmissionId, receipt.admissionId);
  assert.equal(telemetry.userId, receipt.userId);
  assert.equal(telemetry.assessmentId, receipt.assessmentId);
  assert.equal(telemetry.runId, receipt.runId);
  assert.equal(telemetry.totalTokens, receipt.totalTokens);
  assert.equal(
    telemetry.observedChargeMicrocredits,
    receipt.debitedMicrocredits,
  );
  assert.equal(telemetry.debitedMicrocredits, 0n);
  assert.equal(telemetry.chargedMicrocredits, 0n);
  assert.equal(telemetry.calculatedMicrocredits, null);
  assert.equal(telemetry.settledAt, null);
  assert.equal(telemetry.admissionId, null);
  assert.equal(telemetry.recordKind, "TELEMETRY");
  assert.notEqual(telemetry.invocationId, receipt.invocationId);
});

// A preview must never replace the manifest used to reconcile an existing cohort.
test("dry run preserves the existing presentation manifest", async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, resolve } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const dir = mkdtempSync(join(tmpdir(), "lcsp-seed-preview-"));
  const path = join(dir, "manifest.json");
  writeFileSync(path, '{"existing":"cohort"}');
  try {
    execFileSync(
      process.execPath,
      [resolve("scripts/seed-presentation-activity.mjs")],
      {
        // A clean CI checkout has no .env; previews must remain independent of database configuration.
        cwd: dir,
        env: { ...process.env, LCSP_PRESENTATION_REPORT_DIR: dir },
        stdio: "pipe",
      },
    );
    assert.equal(readFileSync(path, "utf8"), '{"existing":"cohort"}');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
