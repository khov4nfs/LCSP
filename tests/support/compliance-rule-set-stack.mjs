// Shared real-stack helper for the COMPLIANCE_RULE_SET vertical/live scripts: a fresh migrated PostgreSQL database
// on the loopback test container, the REAL built API process, worker-authenticated HTTP helpers.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEGAL_SOURCE_CHUNK_STATUSES } from "@lcsp/contracts/legal-source";
import { directRootAdmissionFixture } from "./direct-root-admission.mjs";

export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
export const apiDir = path.join(root, "apps/api");
export const python = path.join(
  root,
  process.platform === "win32"
    ? "deepagents/.venv/Scripts/python.exe"
    : "deepagents/.venv/bin/python",
);
export const workerKey =
  "compliance_rule_set-vertical-worker-key-at-least-32-chars";
export const pythonPath = [
  path.join(root, "deepagents"),
  path.join(root, "deepagents/tests"),
].join(path.delimiter);
export const sha = (text) => createHash("sha256").update(text).digest("hex");
export const contentHash = (text) => `sha256:${sha(text)}`; // legalSource representation of chunk hashes
const requireApi = createRequire(path.join(apiDir, "package.json"));
const { Client } = requireApi("pg");
const directRootFixtures = new Map();
// Load built security only when a vertical needs it; process-control tests need no API build.
export function hashSecret(...args) {
  const mod = requireApi(
    path
      .join(
        apiDir,
        "dist",
        path.relative(apiDir, requireApi.resolve("@lcsp/api/security")),
      )
      .replace(/\.ts$/, ".js"),
  );
  return (mod.hashSecretSync ?? mod.hashSecret)(...args);
}

export async function startStack({
  database,
  apiPort,
  checkpointDatabase = database,
  dbPort = Number(process.env.LCSP_TEST_PG_PORT ?? 55441),
  resetDatabase = true,
  createOnlyDatabase = false,
  signal,
  operationTimeoutMs = 0,
}) {
  const host = "127.0.0.1";
  const databaseUrl = `postgresql://postgres:postgres@${host}:${dbPort}/${database}?schema=public`;
  const checkpointDatabaseUrl = `postgresql://postgres:postgres@${host}:${dbPort}/${checkpointDatabase}`;
  if (checkpointDatabase !== database) {
    assert.match(checkpointDatabase, /^lcsp_assessment_[a-z0-9_]+$/);
  }
  const base = `http://${host}:${apiPort}`;

  const adminClient = new Client({
    connectionString: `postgresql://postgres:postgres@${host}:${dbPort}/postgres`,
    ...(operationTimeoutMs
      ? {
          connectionTimeoutMillis: operationTimeoutMs,
          query_timeout: operationTimeoutMs,
          statement_timeout: operationTimeoutMs,
        }
      : {}),
  });
  console.log(
    `[ASSESSMENT_VERTICAL] START DATABASE_WAIT connect host=${host} port=${dbPort}`,
  );
  await adminClient.connect();
  console.log("[ASSESSMENT_VERTICAL] COMPLETE DATABASE_WAIT connect");
  const adminQuery = async (...args) => {
    try {
      return await adminClient.query(...args);
    } catch (error) {
      console.error(
        `[ASSESSMENT_VERTICAL] FAILED DATABASE_WAIT admin-query code=${error.code ?? "UNKNOWN"}`,
      );
      throw error;
    }
  };
  try {
    signal?.throwIfAborted();
    if (createOnlyDatabase) {
      assert.match(database, /^lcsp360_final_[a-z0-9_]+$/);
      const existing = await adminQuery(
        "SELECT 1 FROM pg_database WHERE datname=$1",
        [database],
      );
      assert.equal(
        existing.rowCount,
        0,
        "Create-only evaluation database already exists; preserve it",
      );
      await adminQuery(`CREATE DATABASE "${database}"`);
    } else if (resetDatabase) {
      await adminQuery(
        `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`,
      );
      await adminQuery(`CREATE DATABASE "${database}"`);
    } else {
      const existing = await adminQuery(
        "SELECT 1 FROM pg_database WHERE datname=$1",
        [database],
      );
      assert.equal(
        existing.rowCount,
        1,
        "Resume requires the existing disposable database",
      );
    }
    if (checkpointDatabase !== database) {
      const existing = await adminQuery(
        "SELECT 1 FROM pg_database WHERE datname=$1",
        [checkpointDatabase],
      );
      if (!existing.rowCount) {
        await adminQuery(`CREATE DATABASE "${checkpointDatabase}"`);
      }
    }
  } finally {
    await adminClient.end();
  }
  console.log("[ASSESSMENT_VERTICAL] START DATABASE_WAIT prisma-migrate-deploy");
  const migrate = spawnSync(
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["--dir", apiDir, "exec", "prisma", "migrate", "deploy"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: operationTimeoutMs,
      shell: process.platform === "win32",
      env: { ...process.env, DATABASE_URL: databaseUrl },
    },
  );
  assert.equal(
    migrate.status,
    0,
    `${migrate.error?.message ?? ""}\n${migrate.stdout ?? ""}${migrate.stderr ?? ""}`,
  );
  console.log("[ASSESSMENT_VERTICAL] COMPLETE DATABASE_WAIT prisma-migrate-deploy");

  const db = new Client({
    connectionString: databaseUrl,
    ...(operationTimeoutMs
      ? {
          connectionTimeoutMillis: operationTimeoutMs,
          query_timeout: operationTimeoutMs,
          statement_timeout: operationTimeoutMs,
        }
      : {}),
  });
  console.log("[ASSESSMENT_VERTICAL] START DATABASE_WAIT runtime-connect");
  await db.connect();
  console.log("[ASSESSMENT_VERTICAL] COMPLETE DATABASE_WAIT runtime-connect");
  const q = async (text, values = []) => {
    try {
      return await db.query(text, values);
    } catch (error) {
      const timedOut =
        error.code === "57014" || /timed? ?out|timeout/iu.test(error.message ?? "");
      console.error(
        `[ASSESSMENT_VERTICAL] ${timedOut ? "FAILED DATABASE_WAIT" : "DATABASE_QUERY_ERROR"} postgres-query code=${error.code ?? "UNKNOWN"}`,
      );
      throw error;
    }
  };

  if (signal?.aborted) {
    await db.end();
    signal.throwIfAborted();
  }
  const log = [];
  const apiEnv = {
    ...process.env,
    PORT: String(apiPort),
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    ...(checkpointDatabase !== database
      ? { LANGGRAPH_CHECKPOINT_DATABASE_URL: checkpointDatabaseUrl }
      : {}),
    RABBITMQ_URL: "amqp://guest:guest@127.0.0.1:55999", // unreachable on purpose: outbox rows stay PENDING
    RABBITMQ_EXCHANGE: "lcsp.events.compliance_rule_setvertical",
    OUTBOX_POLL_INTERVAL_MS: "600000",
    WORKER_API_KEY: workerKey,
    MFA_SECRET_ENCRYPTION_KEY:
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    // API startup requires a strong audit export key; this isolated test stack uses
    // a deterministic non-production value and issues no external download links.
    AUDIT_EXPORT_DOWNLOAD_SIGNING_SECRET: Buffer.alloc(32, 0x41).toString("hex"),
    GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION: "test-kek-v1",
    GITHUB_CLI_CREDENTIAL_KEK_KEYRING: JSON.stringify({
      "test-kek-v1": Buffer.alloc(32, 7).toString("base64"),
    }),
    OAUTH_GOOGLE_CLIENT_ID: "x",
    OAUTH_GOOGLE_CLIENT_SECRET: "x",
    OAUTH_ALLOWED_REDIRECT_ORIGINS: "http://localhost:3000",
    BILLING_SEPAY_BANK_NAME: "T",
    BILLING_SEPAY_BANK_ACCOUNT_NUMBER: "1",
    BILLING_SEPAY_ACCOUNT_HOLDER: "T",
    BILLING_SEPAY_QR_URL_TEMPLATE:
      "https://p.test/qr?amount={amountVnd}&content={paymentCode}",
  };
  const server = spawn(process.execPath, ["--experimental-strip-types", path.join(apiDir, "dist/src/main.js")], {
    cwd: root,
    env: apiEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => log.push(String(d)));
  server.stderr.on("data", (d) => log.push(String(d)));
  const abortServer = () => server.kill("SIGKILL");
  signal?.addEventListener("abort", abortServer, { once: true });
  const stop = async () => {
    signal?.removeEventListener("abort", abortServer);
    if (server.exitCode === null && server.signalCode === null) {
      console.log("[ASSESSMENT_VERTICAL] START CLEANUP_WAIT api-shutdown");
      const waitForExit = (timeoutMs) =>
        new Promise((resolve) => {
          const onExit = () => {
            clearTimeout(timer);
            resolve(true);
          };
          const timer = setTimeout(() => {
            server.removeListener("exit", onExit);
            resolve(false);
          }, timeoutMs);
          server.once("exit", onExit);
        });
      server.kill("SIGTERM");
      const exited = await waitForExit(15_000);
      if (!exited && server.exitCode === null && server.signalCode === null) {
        server.kill("SIGKILL");
        const killed = await waitForExit(5_000);
        if (!killed) {
          console.error(
            "[ASSESSMENT_VERTICAL] FAILED CLEANUP_WAIT api-process-exit",
          );
        }
      }
      console.log("[ASSESSMENT_VERTICAL] COMPLETE CLEANUP_WAIT api-shutdown");
    }
    await directRootFixtures.get(base)?.close();
    directRootFixtures.delete(base);
    await db.end();
  };

  for (let i = 0; ; i += 1) {
    if (signal?.aborted) {
      await stop();
      signal.throwIfAborted();
    }
    try {
      const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) break;
    } catch {
      /* not up yet */
    }
    if (i >= 60 || server.exitCode !== null || server.signalCode !== null) {
      await stop();
      assert.fail(`API did not become healthy:\n${log.join("").slice(-2000)}`);
    }
    if (i === 0) console.log("[ASSESSMENT_VERTICAL] START API_STARTUP_WAIT health");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.log("[ASSESSMENT_VERTICAL] COMPLETE API_STARTUP_WAIT health");

  const call = async (method, route, body, key) => {
    const response = await fetch(
      `${base}/internal/compliance-rule-set/${route}`,
      {
        method,
        signal,
        headers: {
          "content-type": "application/json",
          ...(key ? { "x-worker-api-key": key } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
    );
    return { status: response.status, body: await response.json() };
  };
  // `key` defaults to the real worker key; pass null to send no key.
  const post = (route, body, key = workerKey) => call("POST", route, body, key);
  const get = (route, key = workerKey) => call("GET", route, undefined, key);

  /**
   * Business purpose: Build a pinned legal corpus for the disposable Rule Set stack.
   * Business rules:
   * - The source bytes must match the requested digest and the version must carry the requested lifecycle state.
   * - Active and superseded versions represent published history and carry an activation timestamp.
   * Execution flow:
   * 1. Validate the source digest, then insert the corpus version and its original and document metadata.
   * 2. Insert pinned chunks and the valid retrieval index for that version.
   * Failure cases:
   * - Invalid digests or database constraints stop fixture creation before a preparation can use it.
   * Side effects:
   * - Writes fixture rows to the disposable stack database and returns the version identifier.
   */
  async function seedLegalSource({
    name,
    status,
    documentId,
    chunks,
    sourceBytes,
    sourceSha256,
    officialDocument,
  }) {
    assert.ok(
      Buffer.isBuffer(sourceBytes),
      "sourceBytes must contain the original document bytes",
    );
    assert.equal(typeof sourceSha256, "string", "sourceSha256 is required");
    assert.match(
      sourceSha256,
      /^(?:sha256:)?[a-f0-9]{64}$/,
      "sourceSha256 must be a SHA-256 digest",
    );
    const canonicalSourceDigest = sourceSha256.startsWith("sha256:")
      ? sourceSha256
      : `sha256:${sourceSha256}`;
    assert.equal(
      canonicalSourceDigest,
      contentHash(sourceBytes),
      "sourceSha256 must match the original source bytes",
    );
    const legalSourceId = randomUUID();
    // Published fixture history must remain distinguishable from the one open library draft.
    await q(
      `INSERT INTO "LegalSourceVersion"(id, version, status, "sourceManifest", "activatedAt")
       VALUES ($1,$2,$3::"LegalSourceLifecycleStatus",'{}',
         CASE WHEN $3 IN ('ACTIVE', 'SUPERSEDED') THEN CURRENT_TIMESTAMP END)`,
      [legalSourceId, name, status],
    );
    const documentRow = randomUUID();
    if (officialDocument) {
      await q(
        `INSERT INTO "LegalSourceDocumentBlob"(sha256, bytes, "byteLength")
         VALUES ($1,$2,$3) ON CONFLICT (sha256) DO NOTHING`,
        [officialDocument.sha256, sourceBytes, sourceBytes.length],
      );
      await q(
        `INSERT INTO "LegalSourceDocument"(id,"legalSourceVersionId","documentId",title,"sourceUrl","sourceSha256","blobSha256","sourceEffectStatus")
         VALUES ($1,$2,$3,'Official notice',$4,$5,$6,'IN_FORCE')`,
        [
          documentRow,
          legalSourceId,
          documentId,
          officialDocument.downloadUrl,
          `sha256:${officialDocument.sha256}`,
          officialDocument.sha256,
        ],
      );
    } else {
      await q(
        `INSERT INTO "LegalSourceDocument"(id,"legalSourceVersionId","documentId",title,"sourceUrl","sourceSha256","sourceEffectStatus")
         VALUES ($1,$2,$3,'Synthetic notice','https://example.invalid/n',$4,'IN_FORCE')`,
        [documentRow, legalSourceId, documentId, canonicalSourceDigest],
      );
    }
    for (const chunk of chunks) {
      await q(
        `INSERT INTO "LegalDocumentChunk"(id,"legalSourceVersionId","legalSourceDocumentId","documentId",locator,content,"contentSha256",hierarchy,"legalStatus","legalEffectStatus","legalStatusSourceRef")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'IN_FORCE',$9,$10)`,
        [
          `${name}-${chunk.locator}`,
          legalSourceId,
          documentRow,
          documentId,
          chunk.locator,
          chunk.content,
          chunk.contentSha256,
          JSON.stringify(chunk.hierarchy ?? {}),
          LEGAL_SOURCE_CHUNK_STATUSES.EFFECTIVE,
          `fixture:${name}`,
        ],
      );
    }
    await q(
      `INSERT INTO "LegalRetrievalIndex"(id,"legalSourceVersionId",version,status,"configHash","contentHash","validationManifestRef","validatedAt")
       VALUES ($1,$2,$3,'VALID',$4,$4,$5,now())`,
      [
        randomUUID(),
        legalSourceId,
        `index-${name}`,
        "c".repeat(64),
        `manifest:${name}`,
      ],
    );
    return legalSourceId;
  }

  /**
   * Delivers `times` Legal Source activation events for `legalSourceId` to the real consumer (see
   * deliver-legal-source-activation.mjs) and returns that source's Rule Set Preparation runs.
   */
  async function deliverSourceFixture(
    legalSourceId,
    { times = 1, concurrent = false } = {},
    startHistoricalPreparation = false,
  ) {
    if (startHistoricalPreparation) {
      await q(
        `INSERT INTO "LegalSourceDocumentBlob"(sha256, bytes, "byteLength")
         VALUES ('181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b', 'sample'::bytea, 6)
         ON CONFLICT (sha256) DO NOTHING`,
      );
      await q(
        `UPDATE "LegalSourceDocument"
         SET "sourceUrl" = 'https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/26/l134signed-176941401701024378539.pdf',
             "sourceSha256" = 'sha256:181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b',
             "blobSha256" = '181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b'
         WHERE "legalSourceVersionId" = $1 AND "blobSha256" IS NULL`,
        [legalSourceId],
      );
    }
    const events = Array.from({ length: times }, () => ({
      legalSourceVersionId: legalSourceId,
      correlationId: randomUUID(),
    }));
    const delivered = spawnSync(
      "node",
      [
        path.join(root, "tests/support/deliver-legal-source-activation.mjs"),
        JSON.stringify({ events, concurrent, startHistoricalPreparation }),
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: operationTimeoutMs,
        env: apiEnv,
      },
    );
    assert.equal(delivered.status, 0, delivered.stdout + delivered.stderr);
    const result = JSON.parse(
      delivered.stdout
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .pop(),
    );
    const runs = (
      await q(
        `SELECT id, "idempotencyKey", "requestedBy", "executionState" FROM "RuleSetPreparationRun" WHERE "legalSourceVersionId"=$1 ORDER BY "createdAt"`,
        [legalSourceId],
      )
    ).rows;
    return { ...result, runs, preparationRunId: runs[0]?.id ?? null };
  }

  // Activation is observational; only explicitly named historical fixtures start source-wide runs.
  const activateLegalSource = (id, options) => deliverSourceFixture(id, options, false);
  const startPreparationFixture = (id, options) => deliverSourceFixture(id, options, true);

  /** Copy a read-only corpus export into this disposable DB; activation still uses the real Admin API. */
  async function seedLegalDocuments(corpus) {
    assert.ok(corpus.entries?.length, "A pinned corpus export is required");
    const versionId = randomUUID();
    await q("BEGIN");
    try {
      await q(
        `INSERT INTO "LegalSourceVersion"(id,version,status,"sourceManifest") VALUES ($1,$2,'DRAFT',$3::jsonb)`,
        [
          versionId,
          `acceptance-${versionId}`,
          JSON.stringify({
            ...corpus.version.sourceManifest,
            exportedVersionId: corpus.version.id,
          }),
        ],
      );
      for (const { document, chunks, blob } of corpus.entries) {
        assert.ok(
          chunks.length && blob,
          "Preserve the pinned original bytes and chunks",
        );
        const bytes = Buffer.from(blob.base64, "base64");
        assert.equal(sha(bytes), blob.sha256.replace(/^sha256:/, ""));
        assert.equal(bytes.length, blob.byteLength);
        assert.equal(document.sourceSha256.replace(/^sha256:/, ""), sha(bytes));
        await q(
          `INSERT INTO "LegalSourceDocumentBlob"(sha256,"byteLength",bytes) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
          [blob.sha256, bytes.length, bytes],
        );
        const row = {
          ...document,
          id: randomUUID(),
          legalSourceVersionId: versionId,
        };
        await q(
          `INSERT INTO "LegalSourceDocument" SELECT * FROM jsonb_populate_record(NULL::"LegalSourceDocument",$1::jsonb)`,
          [JSON.stringify(row)],
        );
        const copied = chunks.map((c) => {
          assert.equal(sha(c.content), c.contentSha256.replace(/^sha256:/, ""));
          return {
            ...c,
            id: sha(`${versionId}:${document.documentId}:${c.locator}`),
            legalSourceVersionId: versionId,
            legalSourceDocumentId: row.id,
          };
        });
        await q(
          `INSERT INTO "LegalDocumentChunk" SELECT * FROM jsonb_populate_recordset(NULL::"LegalDocumentChunk",$1::jsonb)`,
          [JSON.stringify(copied)],
        );
      }
      const count = (
        await q(
          `SELECT count(*)::int AS count FROM "LegalDocumentChunk" WHERE "legalSourceVersionId"=$1`,
          [versionId],
        )
      ).rows[0].count;
      assert.equal(
        count,
        corpus.entries.reduce((n, e) => n + e.chunks.length, 0),
      );
      await q("COMMIT");
      return versionId;
    } catch (error) {
      await q("ROLLBACK");
      throw error;
    }
  }

  const materializeLegalSource = async (source) => {
    const result = spawnSync(
      "node",
      [
        path.join(root, "tests/support/materialize-legal-document-graph.mjs"),
        source,
      ],
      {
        cwd: root,
        encoding: "utf8",
        timeout: operationTimeoutMs,
        env: apiEnv,
      },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(
      result.stdout
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .pop(),
    );
  };
  const admission = directRootAdmissionFixture({
    q,
    base,
    databaseUrl,
    workerKey,
    apiDir,
    requestTimeoutMs: operationTimeoutMs,
  });
  directRootFixtures.set(base, admission);
  async function approveRuleCatalogGroupMemberships(ruleSetVersionId) {
    const rules = (
      await q(
        `SELECT "assessmentRuleId", "assessmentRuleVersion", ordinal FROM "AssessmentRule" WHERE "ruleSetVersionId"=$1 ORDER BY ordinal`,
        [ruleSetVersionId],
      )
    ).rows;
    for (const rule of rules) {
      await q(
        `INSERT INTO "RuleCatalogGroupMembership"(
           id, "ruleSetVersionId", "assessmentRuleId", "assessmentRuleVersion",
           "groupId", "taxonomyVersion", "nameEn", "nameVi", "descriptionEn", "descriptionVi",
           "rationaleEn", "rationaleVi", "actor", "lifecycleStage", "sourceReferences",
           ordinal, state, "submittedBy", "approvedBy", "approvedAt"
         ) VALUES (
           $1, $2, $3, $4,
           'USER_FACING_TRANSPARENCY', 'LCSP_RULE_THEMES_V1', 'Transparency', 'Minh bạch',
           'Transparency description', 'Mô tả minh bạch',
           'Rationale', 'Lý do', 'DEPLOYER', 'DEPLOYMENT',
           '[{"documentId":"SYNTHETIC-NOTICE-INSTRUMENT","locator":"art-1"}]'::jsonb,
           $5, 'APPROVED', 'test-user', 'test-admin', now()
         ) ON CONFLICT DO NOTHING`,
        [
          randomUUID(),
          ruleSetVersionId,
          rule.assessmentRuleId,
          rule.assessmentRuleVersion,
          rule.ordinal,
        ],
      );
    }
  }

  return {
    admission,
    server,
    apiEnv,
    db,
    q,
    base,
    post,
    get,
    stop,
    seedLegalSource,
    seedLegalDocuments,
    activateLegalSource,
    startPreparationFixture,
    materializeLegalSource,
    approveRuleCatalogGroupMemberships,
    databaseUrl,
    checkpointDatabaseUrl,
    logs: log,
  };
}

/** Runs a Python script with the repo PYTHONPATH; resolves with the last JSON line it prints. */
/** @param {string} script @param {string[]} args
 * @param {{env?: Record<string,string>, timeoutMs?:number, signal?:AbortSignal, ownedProcessGroup?:boolean, executable?:string}} [options] */
export async function runPython(
  script,
  args,
  {
    env = {},
    timeoutMs = 0,
    signal,
    ownedProcessGroup = false,
    executable = python,
  } = {},
) {
  const admission = ["scripted_root.py", "scripted_root_multi_repository.py", "hitl_root.py", "root_control.py"].includes(path.basename(script))
    ? directRootFixtures.get(args[0]) : null;
  const prepared = admission ? await admission.prepare(args[2]) : null;
  try {
  return await new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(executable, [script, ...args], {
      cwd: root,
      detached: ownedProcessGroup,
      env: {
        ...process.env,
        PYTHONUTF8: "1",
        PYTHONPATH: pythonPath,
        ...env,
        ...(prepared
          ? {
              LCSP_TEST_ROOT_RUNTIME_RUN_ID: prepared.runtimeRunId,
              LCSP_TEST_ROOT_INCARNATION_ID: prepared.runtimeIncarnationId,
            }
          : {}),
      },
    });
    let out = "",
      phaseOutput = "",
      err = "",
      failure;
    const kill = () => {
      try {
        process.kill(ownedProcessGroup ? -child.pid : child.pid, "SIGKILL");
      } catch (error) {
        if (error.code !== "ESRCH") failure = error;
      }
    };
    const abort = () => {
      failure = signal.reason;
      kill();
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const timer = timeoutMs
      ? setTimeout(() => {
          failure = new Error(`Worker deadline ${timeoutMs}ms`);
          kill();
        }, timeoutMs)
      : null;
    child.stdout.on("data", (d) => {
      const text = String(d);
      out += text;
      phaseOutput += text;
      const lines = phaseOutput.split(/\r?\n/u);
      phaseOutput = lines.pop() ?? "";
      for (const line of lines) {
        if (/^PHASE_(?:START|COMPLETE) [A-Z_]+$/u.test(line.trim())) {
          console.log(`[ASSESSMENT_VERTICAL] ${line.trim()}`);
        }
      }
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("error", (error) => {
      failure = error;
    });
    child.on("close", (code, exitSignal) => {
      if (/^PHASE_(?:START|COMPLETE) [A-Z_]+$/u.test(phaseOutput.trim())) {
        console.log(`[ASSESSMENT_VERTICAL] ${phaseOutput.trim()}`);
      }
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (failure || code !== 0)
        return reject(
          failure ??
            new Error(
              `python ${path.basename(script)} exited ${code} signal=${exitSignal} budgetMs=${timeoutMs}\n${err.slice(-3000)}`,
            ),
        );
      try {
        resolve(
          JSON.parse(
            out
              .trim()
              .split("\n")
              .filter((l) => l.startsWith("{"))
              .pop(),
          ),
        );
      } catch (error) {
        reject(error);
      }
    });
  });
  } finally {
    // A closed fixture process has no surviving Python model/tool threads.
    await admission?.release(prepared.runtimeRunId);
  }
}
