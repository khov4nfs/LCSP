// Real migrated PostgreSQL, built API and native PostgresSaver. SCRIPTED model: mechanics only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  ASSESSMENT_LIFECYCLE_STATES,
  AGENT_EXECUTION_STATES,
  BLOCKER_REASONS,
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES,
  ASSESSMENT_FACT_AUTHORITIES,
  RULE_AUDIT_SCOPE_MODES,
  submitRuleDecisionRequestSchema,
} from "@lcsp/contracts/assessment-domain";
import {
  contentHash,
  root,
  runPython,
  startStack,
  workerKey,
} from "./support/compliance-rule-set-stack.mjs";

const requireApi = createRequire(path.join(root, "apps/api/package.json"));
const { Client } = requireApi("pg");

const unresolvableOnly = process.argv.includes("--unresolvable-only");
const stack = await startStack({
  database: unresolvableOnly
    ? "lcsp_assessment_unresolvable_vertical"
    : "lcsp_assessment_vertical",
  apiPort: Number(process.env.LCSP_HITL_TEST_API_PORT ?? 3414),
  checkpointDatabase: process.env.LCSP_TEST_CHECKPOINT_DATABASE,
});
const {
  q,
  base,
  post,
  stop,
  seedLegalSource,
  startPreparationFixture,
  approveRuleCatalogGroupMemberships,
  checkpointDatabaseUrl,
} = stack;
let checks = 0;
const eq = (actual, expected, message) => {
  assert.deepEqual(actual, expected, message);
  checks++;
};
const ok = (actual, message) => {
  assert.ok(actual, message);
  checks++;
};
const http = async (method, route, body, token, worker = false, lease) => {
  const claim = route.match(/^\/internal\/assessment-runtime\/([^/]+)\/claim$/);
  if (claim && worker) body = await stack.admission.prepare(claim[1], body, { manual: true });
  const res = await fetch(`${base}${route}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(worker ? { "x-worker-api-key": workerKey } : {}),
      ...(lease ? { "x-assessment-lease": lease } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status >= 500) console.error(stack.logs.join("").slice(-8000));
  if (res.ok && route.endsWith("/finish")) await stack.admission.finishManual(route.split("/")[3]);
  return { status: res.status, body: await res.json() };
};
const dir = mkdtempSync(path.join(tmpdir(), "lcsp-assessment-hitl-"));
writeFileSync(
  path.join(dir, "README.md"),
  "Notification owner is maintained outside the repository.\n",
);
const script = path.join(root, "deepagents/tests/vertical/hitl_root.py");
const run = (id, mode) =>
  runPython(script, [base, workerKey, id, dir, mode], {
    env: { LANGGRAPH_CHECKPOINT_DATABASE_URL: checkpointDatabaseUrl },
  });
const state = async (id) =>
  (
    await q(
      `SELECT a."lifecycleState" AS als, a."blockerReason" AS blocker, a."blockerReference" AS reference, r."executionState" AS aes, r."threadId" AS thread, r."checkpointId" AS checkpoint, c."caseRevision" AS revision FROM "Assessment" a JOIN "AssessmentRuntime" r ON r."assessmentId"=a.id JOIN "AssessmentCase" c ON c."assessmentId"=a.id WHERE a.id=$1`,
      [id],
    )
  ).rows[0];
const list = async (id, token) =>
  http("GET", `/assessments/${id}/human-requests`, undefined, token);
const answer = (id, requestId, token, body) =>
  http(
    "POST",
    `/assessments/${id}/human-requests/${requestId}/answers`,
    body,
    token,
  );
try {
  const locators = [
    "art-1",
    "art-1::cl-1",
    "art-2",
    "art-2::cl-1",
    "art-3",
    "art-3::cl-1",
    "art-4",
    "art-4::cl-1",
    "art-4::cl-1::pt-a",
    "art-5",
    "art-5::cl-1",
    "art-5::cl-1::pt-a",
    "art-5::cl-1::pt-b",
    "art-6",
    "art-6::cl-1",
  ];
  const sourceBytes = Buffer.from(
    locators.map((locator) => `content ${locator}`).join("\n") + "\n",
    "utf8",
  );
  const lines = sourceBytes.toString("utf8").split("\n");
  const hashes = Object.fromEntries(
    locators.map((locator, index) => [locator, contentHash(lines[index])]),
  );
  const legalSource = await seedLegalSource({
    name: "assessment-hitl",
    status: "ACTIVE",
    documentId: "SYNTHETIC-NOTICE-INSTRUMENT",
    sourceBytes,
    sourceSha256: contentHash(sourceBytes),
    officialDocument: {
      sha256:
        "181b8687613093eaf42d09af506999a22c7b13453ede8ef574ac48de2e1fdd1b",
      downloadUrl:
        "https://congbaocdn.chinhphu.vn/180507251028987904/2026/1/26/l134signed-176941401701024378539.pdf",
    },
    chunks: locators.map((locator, index) => ({
      locator,
      content: lines[index],
      contentSha256: hashes[locator],
    })),
  });
  const seed = path.join(dir, "seed.json");
  writeFileSync(seed, JSON.stringify({ hashes }));
  const prep = await startPreparationFixture(legalSource);
  eq(prep.runs.length, 1, "one Legal Source -> one automatic preparation");
  const prepared = await runPython(
    path.join(root, "deepagents/tests/vertical/scripted_preparation.py"),
    [base, workerKey, prep.preparationRunId, seed, "valid"],
  );
  eq(prepared.state, "SUCCEEDED", JSON.stringify(prepared));
  await approveRuleCatalogGroupMemberships(prepared.submission.ruleSetVersionId);
  const { hashSecret: rawHashSecret, hashSecretSync } = await import(
    pathToFileURL(
      path.join(root, "apps/api/dist/src/platform/security/crypto.utils.js"),
    ).href,
  );
  const hashSecret = hashSecretSync ?? rawHashSecret;
  const password = "CorrectHorseBatteryStaple!";
  const customer = async (email) => {
    const id = randomUUID();
    await q(
      `INSERT INTO "User"(id,email,"passwordHash","emailVerified","failedLoginCount",role,"updatedAt") VALUES ($1,$2,$3,true,0,'CUSTOMER',now())`,
      [id, email, hashSecret(password)],
    );
    // Fund customer test fixtures so Discovery / Rule Audit billing balance gates pass in vertical runs.
    await q(
      `INSERT INTO "BillingWallet"(id,"userId","availableCredits","balanceMicrocredits","accountingUnitVersion",version,"updatedAt") VALUES ($1,$2,100000,100000000000,2,1,now())`,
      [randomUUID(), id],
    );
    const result = await http("POST", "/auth/sign-in", {
      email,
      password,
      organization_id: "org-1",
    });
    eq(result.status, 200, JSON.stringify(result.body));
    return { id, token: result.body.data.session_token };
  };
  const owner = await customer("assessment-owner@acme.test"),
    other = await customer("assessment-other@acme.test");
  const create = async (name, auditMode = "LEGACY_FULL") => {
    const created = await http("POST", "/assessments", { name }, owner.token);
    eq(created.status, 201, JSON.stringify(created.body));
    const id = created.body.data.assessment_id ?? created.body.data.id,
      connection = randomUUID(),
      snapshot = randomUUID();
    await q(
      `INSERT INTO "RepositoryConnection"(id,"assessmentId","userId","installationId","repositoryId","repositoryName","repositoryFullName","defaultBranch",permissions) VALUES ($1,$2,$3,'assessment',$4,'repo','acme/repo','main','{}')`,
      [connection, id, owner.id, `repo-${id}`],
    );
    await q(
      `INSERT INTO "RepositorySnapshot"(id,"assessmentId","connectionId","repositoryId","repositoryFullName","commitSha","providerMetadata","actorId") VALUES ($1,$2,$3,$4,'acme/repo',$5,'{}',$6)`,
      [snapshot, id, connection, `repo-${id}`, "c".repeat(40), owner.id],
    );
    await q(
      `UPDATE "AssessmentCase" SET "auditMode"=$2 WHERE "assessmentId"=$1`,
      [id, auditMode],
    );
    const setup = await http(
      "POST",
      `/assessments/${id}/repository-setup/complete`,
      undefined,
      owner.token,
    );
    eq(setup.status, 201, JSON.stringify(setup.body));
    if (auditMode === "CUSTOMER_SELECTED") {
      // The local scripted Root fixture has no independent discovery scanner.
      // Settle its lease through the real worker protocol before audit admission.
      const route = `/assessments/${id}/discovery-runs/latest`;
      const latest = await http("GET", route, undefined, owner.token);
      eq(latest.status, 200, JSON.stringify(latest.body));
      ok(latest.body.data.available, "setup enqueues discovery");
      eq(latest.body.data.runs.length, 1);
      const [run] = latest.body.data.runs;
      eq(run.status, "QUEUED");
      const workerRoute = `/internal/assessment-discovery/${id}/runs/${run.runId}`;
      const claim = await http("POST", `${workerRoute}/claim`, undefined, undefined, true);
      eq(claim.status, 200, JSON.stringify(claim.body));
      eq(claim.body.data.alreadyCompleted, false);
      const failed = await http("POST", `${workerRoute}/fail`, {
        leaseToken: claim.body.data.leaseToken,
        errorCode: "VERTICAL_FIXTURE_SCANNER_UNAVAILABLE",
      }, undefined, true);
      eq(failed.status, 200, JSON.stringify(failed.body));
      const settled = await http("GET", route, undefined, owner.token);
      eq(settled.status, 200, JSON.stringify(settled.body));
      eq(settled.body.data.runs[0].status, "FAILED");
    }
    return id;
  };
  // BROWSER customer Stop/Continue uses native checkpoints of the Root, separate from human waits.
  const pausedAssessment = await create(
    "BROWSER native Root Stop and Continue",
    "CUSTOMER_SELECTED",
  );
  const ruleCatalog = await http(
    "GET",
    `/assessments/${pausedAssessment}/rules?offset=0&limit=100`,
    undefined,
    owner.token,
  );
  eq(ruleCatalog.status, 200, JSON.stringify(ruleCatalog.body));
  const selectedRule = ruleCatalog.body.data.rules[0];
  const selectedAudit = await http(
    "POST",
    `/assessments/${pausedAssessment}/rule-audits`,
    {
      idempotencyKey: randomUUID(),
      expectedAuditRevision: ruleCatalog.body.data.auditRevision,
      ruleSetVersionId: ruleCatalog.body.data.ruleSetVersionId,
      ruleSetDigest: ruleCatalog.body.data.ruleSetDigest,
      repositorySnapshotId: ruleCatalog.body.data.repositorySnapshotId,
      repositoryCommit: ruleCatalog.body.data.repositoryCommit,
      scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
      rules: [
        {
          assessmentRuleId: selectedRule.assessmentRuleId,
          assessmentRuleVersion: selectedRule.assessmentRuleVersion,
        },
      ],
    },
    owner.token,
  );
  eq(selectedAudit.status, 201, JSON.stringify(selectedAudit.body));
  eq(selectedAudit.body.data.requested, 1);

  // Internal worker writes must enforce this request's membership even when a rule has old coverage.
  const scopeAssessment = await create(
    "Selected scope API write authorization",
    "CUSTOMER_SELECTED",
  );
  const scopeCatalog = await http(
    "GET",
    `/assessments/${scopeAssessment}/rules?offset=0&limit=100`,
    undefined,
    owner.token,
  );
  eq(scopeCatalog.status, 200, JSON.stringify(scopeCatalog.body));
  const scopeRule = scopeCatalog.body.data.rules[0];
  const excludedRule = scopeCatalog.body.data.rules[1];
  const scopeAudit = await http(
    "POST",
    `/assessments/${scopeAssessment}/rule-audits`,
    {
      idempotencyKey: randomUUID(),
      expectedAuditRevision: scopeCatalog.body.data.auditRevision,
      ruleSetVersionId: scopeCatalog.body.data.ruleSetVersionId,
      ruleSetDigest: scopeCatalog.body.data.ruleSetDigest,
      repositorySnapshotId: scopeCatalog.body.data.repositorySnapshotId,
      repositoryCommit: scopeCatalog.body.data.repositoryCommit,
      scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
      rules: [
        {
          assessmentRuleId: scopeRule.assessmentRuleId,
          assessmentRuleVersion: scopeRule.assessmentRuleVersion,
        },
      ],
    },
    owner.token,
  );
  eq(scopeAudit.status, 201, JSON.stringify(scopeAudit.body));
  const scopeClaim = await http(
    "POST",
    `/internal/assessment-runtime/${scopeAssessment}/claim`,
    {},
    undefined,
    true,
  );
  eq(scopeClaim.status, 200, JSON.stringify(scopeClaim.body));
  const lease = scopeClaim.body.data.leaseToken;
  await q(
    `INSERT INTO "AssessmentDecisionCoverage"("assessmentId","assessmentRuleId","ruleSetVersionId","assessmentRuleVersion","resolutionState","updatedAt")
     SELECT $1,r."assessmentRuleId",c."ruleSetVersionId",r."assessmentRuleVersion",'PENDING',now()
     FROM "AssessmentCase" c JOIN "AssessmentRule" r ON r."ruleSetVersionId"=c."ruleSetVersionId"
     WHERE c."assessmentId"=$1 AND r."assessmentRuleId"=$2`,
    [scopeAssessment, excludedRule.assessmentRuleId],
  );
  const expectedCaseRevision = Number((
    await q(
      `SELECT "caseRevision" AS revision FROM "AssessmentCase" WHERE "assessmentId"=$1`,
      [scopeAssessment],
    )
  ).rows[0].revision);
  const historicalDecisionId = randomUUID();
  const historicalDecision = {
    assessmentRuleId: excludedRule.assessmentRuleId,
    assessmentRuleVersion: excludedRule.assessmentRuleVersion,
    scopeId: "prior-audit-scope",
    ruleSetVersionId: scopeCatalog.body.data.ruleSetVersionId,
    repositorySnapshotId: scopeCatalog.body.data.repositorySnapshotId,
    repositoryCommit: scopeCatalog.body.data.repositoryCommit,
    caseRevision: expectedCaseRevision,
    legalContextRefs: [{ legalContextId: "LR-HISTORICAL-FIXTURE" }],
    applicability: "NOT_APPLICABLE",
    rationale: "Historical accepted fixture result.",
    references: [],
    criteria: [],
    compliance: null,
  };
  await q(
    `INSERT INTO "AssessmentRuleDecision"("decisionId","assessmentId","ruleSetVersionId","assessmentRuleId","assessmentRuleVersion","scopeId","decisionRevision","state","applicability","repositoryCommit","caseRevision","idempotencyKey","requestDigest","decision")
     VALUES ($1,$2,$3,$4,$5,$6,1,'ACCEPTED','NOT_APPLICABLE',$7,$8,$9,$10,$11::jsonb)`,
    [
      historicalDecisionId,
      scopeAssessment,
      scopeCatalog.body.data.ruleSetVersionId,
      excludedRule.assessmentRuleId,
      excludedRule.assessmentRuleVersion,
      historicalDecision.scopeId,
      scopeCatalog.body.data.repositoryCommit,
      expectedCaseRevision,
      randomUUID(),
      "historical-fixture-digest",
      JSON.stringify(historicalDecision),
    ],
  );
  for (const resolutionState of ["RESOLVED", "INVALIDATED", "INVESTIGATING"]) {
    if (resolutionState === "INVESTIGATING")
      await q(
        `UPDATE "AssessmentDecisionCoverage" SET "resolutionState"='INVESTIGATING' WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
        [scopeAssessment, excludedRule.assessmentRuleId],
      );
    else if (resolutionState === "INVALIDATED")
      await q(
        `UPDATE "AssessmentDecisionCoverage" SET "resolutionState"='INVALIDATED' WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
        [scopeAssessment, excludedRule.assessmentRuleId],
      );
    else {
      await q(
        `UPDATE "AssessmentDecisionCoverage" SET "resolutionState"='INVESTIGATING' WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
        [scopeAssessment, excludedRule.assessmentRuleId],
      );
      await q(
        `UPDATE "AssessmentDecisionCoverage" SET "resolutionState"='RESOLVED',"currentDecisionId"=$3,"decisionRevision"=1 WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
        [scopeAssessment, excludedRule.assessmentRuleId, historicalDecisionId],
      );
    }
    const investigate = await http(
      "POST",
      `/internal/assessment-runtime/${scopeAssessment}/investigations`,
      { assessmentRuleId: excludedRule.assessmentRuleId },
      undefined,
      true,
      lease,
    );
    eq(investigate.status, 403, JSON.stringify(investigate.body));
    eq(
      investigate.body.problem.code,
      ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    );
    const decisionPayload = {
      expectedDecisionRevision: 0,
      idempotencyKey: randomUUID(),
      decision: {
        assessmentRuleId: excludedRule.assessmentRuleId,
        assessmentRuleVersion: excludedRule.assessmentRuleVersion,
        scopeId: `scope-${resolutionState}`,
        ruleSetVersionId: scopeCatalog.body.data.ruleSetVersionId,
        repositorySnapshotId: scopeCatalog.body.data.repositorySnapshotId,
        repositoryCommit: scopeCatalog.body.data.repositoryCommit,
        caseRevision: expectedCaseRevision,
        legalContextRefs: [{ legalContextId: "LR-OUT-OF-SCOPE" }],
        applicability: "NOT_APPLICABLE",
        rationale: "Scope authorization regression fixture.",
        references: [{ type: "ASSESSMENT_EVIDENCE", evidenceId: randomUUID() }],
        criteria: [],
        compliance: null,
      },
    };
    const parsedDecision = submitRuleDecisionRequestSchema.safeParse(decisionPayload);
    ok(parsedDecision.success, JSON.stringify(parsedDecision));
    const decision = await http(
      "POST",
      `/internal/assessment-runtime/${scopeAssessment}/decisions`,
      decisionPayload,
      undefined,
      true,
      lease,
    );
    eq(decision.status, 403, JSON.stringify(decision.body));
    eq(
      decision.body.problem.code,
      ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
    );
    const coverageState = (
      await q(
        `SELECT "resolutionState" AS state FROM "AssessmentDecisionCoverage" WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
        [scopeAssessment, excludedRule.assessmentRuleId],
      )
    ).rows[0].state;
    eq(
      coverageState,
      resolutionState,
      "nonmember writes do not mutate historical coverage",
    );
  }
  const humanRequest = await http(
    "POST",
    `/internal/assessment-runtime/${scopeAssessment}/human-requests`,
    {
      assessmentRuleId: excludedRule.assessmentRuleId,
      criterionIds: [],
      question: "Who owns the excluded rule's process?",
      unresolvedFact: "The owner is unknown.",
      decisionImpact: ["Ownership decides the applicable duty."],
      resolutionAttempts: ["Reviewed the available repository evidence."],
      controlType: "FREE_TEXT",
      choices: [],
      expectedCaseRevision,
      idempotencyKey: randomUUID(),
    },
    undefined,
    true,
    lease,
  );
  eq(humanRequest.status, 403, JSON.stringify(humanRequest.body));
  eq(
    humanRequest.body.problem.code,
    ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID,
  );
  const releaseScopeLease = await http(
    "POST",
    `/internal/assessment-runtime/${scopeAssessment}/finish`,
    { state: AGENT_EXECUTION_STATES.FAILED },
    undefined,
    true,
    lease,
  );
  eq(releaseScopeLease.status, 200, JSON.stringify(releaseScopeLease.body));
  const controlScript = path.join(
    root,
    "deepagents/tests/vertical/root_control.py",
  );
  const controlRun = (mode) =>
    runPython(controlScript, [base, workerKey, pausedAssessment, dir, mode], {
      env: {
        LANGGRAPH_CHECKPOINT_DATABASE_URL: checkpointDatabaseUrl,
        ASSESSMENT_CUSTOMER_TOKEN: owner.token,
      },
    });
  const paused = await controlRun("pause");
  eq(
    paused.result.state,
    AGENT_EXECUTION_STATES.PAUSED,
    JSON.stringify(paused),
  );
  const pausedState = await state(pausedAssessment);
  eq(
    [pausedState.als, pausedState.aes],
    [ASSESSMENT_LIFECYCLE_STATES.PAUSED, AGENT_EXECUTION_STATES.PAUSED],
  );
  eq(pausedState.checkpoint, paused.result.checkpointId);
  eq(
    paused.graphConfig,
    {
      threadId: selectedAudit.body.data.requestId,
      checkpointNamespace: "",
    },
    "selected Stop persists on its request's native root thread",
  );
  const stopReplay = await http(
    "POST",
    `/assessments/${pausedAssessment}/runtime/stop`,
    { targetRunId: paused.result.executionId },
    owner.token,
  );
  eq(stopReplay.body.data.state, "STOPPED");
  eq(
    (
      await http(
        "POST",
        `/assessments/${pausedAssessment}/runtime/continue`,
        { targetRunId: randomUUID() },
        owner.token,
      )
    ).status,
    409,
  );
  eq(
    (
      await http(
        "POST",
        `/assessments/${pausedAssessment}/runtime/continue`,
        { targetRunId: paused.result.executionId },
        other.token,
      )
    ).status,
    404,
  );
  const continued = await http(
    "POST",
    `/assessments/${pausedAssessment}/runtime/continue`,
    { targetRunId: paused.result.executionId },
    owner.token,
  );
  eq(continued.status, 201, JSON.stringify(continued.body));
  eq(continued.body.data.state, "RESUME_REQUESTED");
  eq((await state(pausedAssessment)).als, ASSESSMENT_LIFECYCLE_STATES.PAUSED); // request != acknowledgement
  // The offline resume scripts stop before domain completion and then exhaust their model.
  // Preserve ACTIVE state; execution must fail instead of reporting premature success.
  const resumedControl = await controlRun("resume");
  eq(
    resumedControl.result.state,
    AGENT_EXECUTION_STATES.FAILED,
    JSON.stringify(resumedControl),
  );
  eq(
    [resumedControl.result.threadId, resumedControl.result.executionId],
    [paused.result.threadId, paused.result.executionId],
  );
  eq(
    resumedControl.graphConfig,
    paused.graphConfig,
    "Continue reuses the selected request checkpoint thread",
  );
  ok(
    resumedControl.pid !== paused.pid,
    "replacement worker resumed the same checkpoint",
  );
  eq((await state(pausedAssessment)).als, ASSESSMENT_LIFECYCLE_STATES.ACTIVE);
  const customerDetail = await http(
    "GET",
    `/assessments/${pausedAssessment}`,
    undefined,
    owner.token,
  );
  eq(customerDetail.body.data.runtime.threadId, paused.result.threadId);
  eq(
    customerDetail.body.data.lifecycle.state,
    ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
  );
  eq(
    (
      await http(
        "GET",
        `/assessments/${pausedAssessment}/interview`,
        undefined,
        owner.token,
      )
    ).status,
    404,
  );
  eq(
    (
      await http(
        "GET",
        `/assessments/${pausedAssessment}/readiness`,
        undefined,
        owner.token,
      )
    ).status,
    404,
  );

  if (unresolvableOnly) {
    writeFileSync(
      path.join(dir, "README.md"),
      "Historical notification ownership records were permanently destroyed; no alternate records are available under this assessment contract.\n",
    );
    const E = await create("ASSESSMENT permanently unobtainable human fact");
    const blocked = await run(E, "unresolvable");
    eq(
      blocked.result.state,
      AGENT_EXECUTION_STATES.INTERRUPTED,
      JSON.stringify(blocked),
    );
    eq(blocked.apiChecks, [
      ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_NOT_FOUND,
      ASSESSMENT_DOMAIN_ERROR_CODES.CASE_REVISION_STALE,
      ASSESSMENT_DOMAIN_ERROR_CODES.HUMAN_REQUEST_REVISION_STALE,
      ASSESSMENT_DOMAIN_ERROR_CODES.EVIDENCE_REFERENCE_INVALID,
      "REPLAYED",
      ASSESSMENT_DOMAIN_ERROR_CODES.IDEMPOTENCY_CONFLICT,
    ]);
    const waiting = await state(E);
    eq(
      [waiting.als, waiting.aes, waiting.blocker],
      [
        ASSESSMENT_LIFECYCLE_STATES.BLOCKED,
        AGENT_EXECUTION_STATES.INTERRUPTED,
        BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE,
      ],
    );
    const [request] = (await list(E, owner.token)).body.data.requests;
    eq(waiting.reference, { humanResolutionRequestId: request.requestId });
    eq(request.checkpointId, waiting.checkpoint);
    eq(
      (
        await http(
          "POST",
          `/internal/assessment-runtime/${E}/claim`,
          undefined,
          undefined,
          true,
        )
      ).status,
      409,
    );
    const unknown = await answer(E, request.requestId, owner.token, {
      expectedCaseRevision: 0,
      expectedRequestRevision: 0,
      idempotencyKey: "assessment-blocked-unknown",
      doesNotKnow: true,
    });
    eq(
      [unknown.status, unknown.body.data.status, unknown.body.data.resumed],
      [200, HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN, false],
    );
    eq((await state(E)).als, ASSESSMENT_LIFECYCLE_STATES.BLOCKED);
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AssessmentRuleDecision" WHERE "assessmentId"=$1`,
          [E],
        )
      ).rows[0].n,
      0,
    );
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AssessmentArtifact" WHERE "assessmentId"=$1`,
          [E],
        )
      ).rows[0].n,
      0,
    );
    eq(
      (
        await q(
          `SELECT "resolutionState" FROM "AssessmentDecisionCoverage" WHERE "assessmentId"=$1 AND "assessmentRuleId"=$2`,
          [E, "ER-RET"],
        )
      ).rows[0].resolutionState,
      DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT,
    );
    const known = await answer(E, request.requestId, owner.token, {
      expectedCaseRevision: 0,
      expectedRequestRevision: 1,
      idempotencyKey: "assessment-blocked-recovered-fact",
      doesNotKnow: false,
      answer:
        "A newly recovered approved archive identifies Customer Operations as the historical owner.",
    });
    eq(
      [known.status, known.body.data.status, known.body.data.resumed],
      [200, HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED, true],
    );
    eq(
      [(await state(E)).als, (await state(E)).blocker],
      [ASSESSMENT_LIFECYCLE_STATES.ACTIVE, null],
    );
    const resumed = await run(E, "resume");
    eq(
      [resumed.result.state, resumed.result.threadId],
      [AGENT_EXECUTION_STATES.FAILED, waiting.thread],
    );
    eq((await list(E, owner.token)).body.data.requests.length, 1);
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AuditEvent" WHERE "resourceId"=$1 AND "eventType"=$2`,
          [
            E,
            ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_FACT_UNRESOLVABLE_REPORTED,
          ],
        )
      ).rows[0].n,
      1,
    );

    const F = await create("ASSESSMENT blocked human checkpoint crash");
    await assert.rejects(run(F, "unresolvable-crash"), /exited 73/);
    checks++;
    const crashed = await state(F);
    eq(
      [crashed.als, crashed.aes],
      [ASSESSMENT_LIFECYCLE_STATES.BLOCKED, AGENT_EXECUTION_STATES.RUNNING],
    );
    await q(
      `UPDATE "AssessmentRuntime" SET "leaseExpiresAt"=now()-interval '1 second' WHERE "assessmentId"=$1`,
      [F],
    );
    const recovered = await run(F, "resume");
    eq(
      [recovered.result.state, recovered.result.threadId],
      [AGENT_EXECUTION_STATES.INTERRUPTED, crashed.thread],
    );
    const [recoveredRequest] = (await list(F, owner.token)).body.data.requests;
    eq(
      (
        await answer(F, recoveredRequest.requestId, owner.token, {
          expectedCaseRevision: 0,
          expectedRequestRevision: 0,
          idempotencyKey: "assessment-blocked-crash-answer",
          doesNotKnow: false,
          answer: "Recovered archive identifies Customer Operations.",
        })
      ).body.data.resumed,
      true,
    );
    eq((await run(F, "resume")).result.threadId, crashed.thread);
    eq((await list(F, owner.token)).body.data.requests.length, 1);
    const G = await create("ASSESSMENT blocked human crash before checkpoint");
    await assert.rejects(
      run(G, "unresolvable-crash-before-checkpoint"),
      /exited 75/,
    );
    checks++;
    const beforeCheckpoint = await state(G);
    eq(
      [beforeCheckpoint.als, beforeCheckpoint.aes],
      [ASSESSMENT_LIFECYCLE_STATES.BLOCKED, AGENT_EXECUTION_STATES.RUNNING],
    );
    await q(
      `UPDATE "AssessmentRuntime" SET "leaseExpiresAt"=now()-interval '1 second' WHERE "assessmentId"=$1`,
      [G],
    );
    const replayed = await run(G, "resume");
    eq(
      [replayed.result.state, replayed.result.threadId],
      [AGENT_EXECUTION_STATES.INTERRUPTED, beforeCheckpoint.thread],
    );
    eq((await list(G, owner.token)).body.data.requests.length, 1);
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AuditEvent" WHERE "resourceId"=$1 AND "eventType"=$2`,
          [
            G,
            ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_FACT_UNRESOLVABLE_REPORTED,
          ],
        )
      ).rows[0].n,
      1,
    );

    const H = await create("ASSESSMENT legacy checkpoint with multiple permanently unavailable facts");
    eq(
      (await run(H, "legacy-unresolvable-multiple")).result.state,
      AGENT_EXECUTION_STATES.INTERRUPTED,
    );
    const multipleState = await state(H);
    const multipleRequests = (await list(H, owner.token)).body.data.requests;
    eq(multipleRequests.length, 2);
    const firstBlockedRequest = multipleRequests.find(
      ({ requestId }) =>
        requestId === multipleState.reference.humanResolutionRequestId,
    );
    const otherBlockedRequest = multipleRequests.find(
      ({ requestId }) => requestId !== firstBlockedRequest.requestId,
    );
    const knownAnswer = (revision) => ({
      expectedCaseRevision: revision,
      expectedRequestRevision: 0,
      idempotencyKey: `assessment-multiple-blocked-answer-${revision}`,
      doesNotKnow: false,
      answer:
        "Newly recovered approved archive identifies Customer Operations.",
    });
    eq(
      (
        await answer(
          H,
          firstBlockedRequest.requestId,
          owner.token,
          knownAnswer(0),
        )
      ).body.data.resumed,
      false,
    );
    eq((await state(H)).als, ASSESSMENT_LIFECYCLE_STATES.BLOCKED);
    eq(
      (
        await answer(
          H,
          otherBlockedRequest.requestId,
          owner.token,
          knownAnswer(1),
        )
      ).body.data.resumed,
      true,
    );
    eq(
      [(await run(H, "resume")).result.threadId, (await state(H)).als],
      [multipleState.thread, ASSESSMENT_LIFECYCLE_STATES.ACTIVE],
    );
    eq((await list(H, owner.token)).body.data.requests.length, 2);
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AuditEvent" WHERE "resourceId"=$1 AND "eventType"=$2`,
          [
            H,
            ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_FACT_UNRESOLVABLE_REPORTED,
          ],
        )
      ).rows[0].n,
      2,
    );

    const I = await create(
      "ASSESSMENT rejected unavailable claim retains native wait",
    );
    eq(
      (await run(I, "unresolvable-rejected")).result.state,
      AGENT_EXECUTION_STATES.INTERRUPTED,
    );
    const rejectedState = await state(I);
    eq(
      [rejectedState.als, rejectedState.blocker],
      [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN, null],
    );
    ok(
      rejectedState.checkpoint,
      "rejected claim keeps the durable material question checkpointed",
    );
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AuditEvent" WHERE "resourceId"=$1 AND "eventType"=$2`,
          [
            I,
            ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES.HUMAN_FACT_UNRESOLVABLE_REPORTED,
          ],
        )
      ).rows[0].n,
      0,
    );

    console.log(
      JSON.stringify({
        gate: "ASSESSMENT unresolvable human fact mechanics",
        checks,
        result: "PASS",
        sameThread: waiting.thread,
        checkpoint: waiting.checkpoint,
        crashThread: crashed.thread,
        proof:
          "real migrated DB/API/PostgresSaver; scripted model; separate processes",
      }),
    );
  } else {
    const A = await create("ASSESSMENT known and unknown answer");
    const first = await run(A, "ask");
    eq(first.result.state, "INTERRUPTED", JSON.stringify(first));
    const waiting = await state(A);
    eq([waiting.als, waiting.aes], ["WAITING_FOR_HUMAN", "INTERRUPTED"]);
    eq(waiting.checkpoint, first.result.checkpointId);
    const current = (await list(A, owner.token)).body.data;
    eq(current.requests.length, 1);
    const request = current.requests[0];
    eq(request.checkpointId, waiting.checkpoint);
    eq(request.status, "OPEN");
    eq((await list(A, other.token)).status, 404);
    const unknown = {
      expectedCaseRevision: 0,
      expectedRequestRevision: 0,
      idempotencyKey: "assessment-unknown-answer",
      doesNotKnow: true,
    };
    eq((await answer(A, request.requestId, other.token, unknown)).status, 404);
    const unknownResult = await answer(
      A,
      request.requestId,
      owner.token,
      unknown,
    );
    eq(unknownResult.status, 200, JSON.stringify(unknownResult.body));
    // resumed means checkpoint-bound Root review was scheduled; UNKNOWN remains OPEN and creates no fact.
    eq(
      [
        unknownResult.body.data.status,
        unknownResult.body.data.caseRevision,
        unknownResult.body.data.resumed,
      ],
      ["OPEN", 0, true],
    );
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AssessmentCaseFact" WHERE "assessmentId"=$1`,
          [A],
        )
      ).rows[0].n,
      0,
    );
    eq((await state(A)).als, "WAITING_FOR_HUMAN");
    eq(
      (await answer(A, request.requestId, owner.token, unknown)).body.data
        .replayed,
      true,
    );
    const known = {
      expectedCaseRevision: 0,
      expectedRequestRevision: 1,
      idempotencyKey: "assessment-known-answer",
      doesNotKnow: false,
      answer: "Customer operations team",
    };
    eq(
      (
        await answer(A, request.requestId, owner.token, {
          ...known,
          expectedRequestRevision: 0,
        })
      ).body.problem.code,
      "ASSESSMENT_HUMAN_REQUEST_REVISION_STALE",
    );
    const knownResult = await answer(A, request.requestId, owner.token, known);
    eq(knownResult.status, 200, JSON.stringify(knownResult.body));
    eq(
      [
        knownResult.body.data.status,
        knownResult.body.data.caseRevision,
        knownResult.body.data.resumed,
      ],
      ["RESOLVED", 1, true],
    );
    eq(
      (
        await q(
          `SELECT authority, statement FROM "AssessmentCaseFact" WHERE "assessmentId"=$1 AND "factId"=$2`,
          [A, knownResult.body.data.factId],
        )
      ).rows[0],
      {
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        statement: `Customer answer: ${known.answer}\nAgent-authored question (context only): ${request.question}`,
      },
      "The customer's answer must remain distinguishable from the agent's question and its assumptions",
    );
    eq(
      (
        await q(
          `SELECT count(*)::int n FROM "AssessmentEvidence" WHERE "assessmentId"=$1 AND type='HUMAN_ANSWER'`,
          [A],
        )
      ).rows[0].n,
      1,
    );
    eq(
      (await answer(A, request.requestId, owner.token, known)).body.data
        .replayed,
      true,
    );
    eq(
      (
        await answer(A, request.requestId, owner.token, {
          ...known,
          answer: "Different answer",
        })
      ).body.problem.code,
      "ASSESSMENT_IDEMPOTENCY_CONFLICT",
    );
    const resumed = await run(A, "resume");
    eq(
      resumed.result.state,
      AGENT_EXECUTION_STATES.FAILED,
      JSON.stringify(resumed),
    );
    eq(resumed.result.threadId, waiting.thread);
    ok(resumed.pid !== first.pid, "new process");
    eq((await list(A, owner.token)).body.data.requests.length, 1);
    eq((await state(A)).revision, 1);
    const B = await create("ASSESSMENT legacy checkpoint with multiple blockers");
    const multi = await run(B, "legacy-multiple");
    eq(multi.result.state, "INTERRUPTED", JSON.stringify(multi));
    const requests = (await list(B, owner.token)).body.data.requests;
    eq(requests.length, 2);
    const body = (i) => ({
      expectedCaseRevision: i,
      expectedRequestRevision: 0,
      idempotencyKey: `assessment-multiple-${i}`,
      doesNotKnow: false,
      answer: "Customer operations team",
    });
    eq(
      (await answer(B, requests[0].requestId, owner.token, body(0))).body.data
        .resumed,
      false,
    );
    eq((await state(B)).als, "WAITING_FOR_HUMAN");
    eq(
      (await answer(B, requests[1].requestId, owner.token, body(0))).body
        .problem.code,
      "ASSESSMENT_CASE_REVISION_STALE",
    );
    eq(
      (await answer(B, requests[1].requestId, owner.token, body(1))).body.data
        .resumed,
      true,
    );
    eq((await run(B, "resume")).result.state, AGENT_EXECUTION_STATES.FAILED);
    eq((await list(B, owner.token)).body.data.requests.length, 2);
    const C = await create("ASSESSMENT crash before settlement");
    await assert.rejects(run(C, "crash"), /exited 73/);
    checks++;
    const crashed = await state(C);
    eq([crashed.als, crashed.aes], ["WAITING_FOR_HUMAN", "RUNNING"]);
    await q(
      `UPDATE "AssessmentRuntime" SET "leaseExpiresAt"=now()-interval '1 second' WHERE "assessmentId"=$1`,
      [C],
    );
    const recovered = await run(C, "resume");
    eq(recovered.result.state, "INTERRUPTED", JSON.stringify(recovered));
    eq(recovered.result.threadId, crashed.thread);
    const recoveredRequest = (await list(C, owner.token)).body.data.requests;
    eq(recoveredRequest.length, 1);
    eq(
      (await answer(C, recoveredRequest[0].requestId, owner.token, body(0)))
        .body.data.resumed,
      true,
    );
    const final = await run(C, "resume");
    eq(
      final.result.state,
      AGENT_EXECUTION_STATES.FAILED,
      JSON.stringify(final),
    );
    eq(final.result.threadId, crashed.thread);
    eq((await list(C, owner.token)).body.data.requests.length, 1);
    const D = await create("ASSESSMENT crash before native checkpoint");
    await assert.rejects(run(D, "crash-before-checkpoint"), /exited 74/);
    checks++;
    const beforeCheckpoint = await state(D);
    eq(
      [beforeCheckpoint.als, beforeCheckpoint.aes],
      ["WAITING_FOR_HUMAN", "RUNNING"],
    );
    await q(
      `UPDATE "AssessmentRuntime" SET "leaseExpiresAt"=now()-interval '1 second' WHERE "assessmentId"=$1`,
      [D],
    );
    const replayedRequest = await run(D, "ask");
    eq(
      replayedRequest.result.state,
      "INTERRUPTED",
      JSON.stringify(replayedRequest),
    );
    const afterReplay = (await list(D, owner.token)).body.data.requests;
    eq(afterReplay.length, 1);
    eq(
      (await answer(D, afterReplay[0].requestId, owner.token, body(0))).body
        .data.resumed,
      true,
    );
    eq((await run(D, "resume")).result.state, AGENT_EXECUTION_STATES.FAILED);
    eq((await list(D, owner.token)).body.data.requests.length, 1);
    console.log(
      JSON.stringify({
        gate: "ASSESSMENT HITL mechanics",
        checks,
        result: "PASS",
        sameThread: waiting.thread,
        checkpoint: waiting.checkpoint,
        crashThread: crashed.thread,
        proof:
          "real migrated DB/API/PostgresSaver; scripted model; separate processes",
      }),
    );
  }
  if (process.env.LCSP_TEST_CHECKPOINT_DATABASE) {
    eq(
      (await q(`SELECT to_regclass('public.checkpoints')::text AS name`))
        .rows[0].name,
      null,
      "Stop/Continue and human-interrupt crash recovery used the separate native checkpoint database",
    );

    // Real separate-database missing-pointer recovery regression:
    const sep = await create(
      "SEPARATE CHECKPOINT DATABASE missing pointer recovery",
    );
    const sepCase = (
      await q(
        `SELECT "ruleSetVersionId", "repositorySnapshotId", "repositoryCommit" FROM "AssessmentCase" WHERE "assessmentId"=$1`,
        [sep],
      )
    ).rows[0];
    const sepState = await state(sep);
    const checkpointDbClient = new Client({
      connectionString: checkpointDatabaseUrl,
    });
    await checkpointDbClient.connect();

    try {
      const failedExecutionId = randomUUID();
      const failedRunId = randomUUID();
      const checkpointId = randomUUID();
      const now = new Date();
      const checkpointTs = now.toISOString();
      const turnCreatedAt = new Date(now.getTime() - 10000)
        .toISOString()
        .replace("T", " ")
        .replace("Z", "");
      const turnUpdatedAt = new Date(now.getTime() + 10000)
        .toISOString()
        .replace("T", " ")
        .replace("Z", "");

      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      await q(
        `INSERT INTO "AssessmentRuntimeTurn"(id, "assessmentId", "threadId", boundary, "logicalRunId", "correlationId", "contextJson", "checkpointJson", state, "createdAt", "updatedAt")
         VALUES ($1, $2, $3, 'ASSESSMENT_ROOT', $4, $5, $6::jsonb, NULL, 'COMPLETED', $7, $8)`,
        [
          failedExecutionId,
          sep,
          sepState.thread,
          failedRunId,
          randomUUID(),
          JSON.stringify({ runtimeRunId: failedRunId }),
          turnCreatedAt,
          turnUpdatedAt,
        ],
      );

      const validMetadata = {
        assessment_id: sep,
        lcsp_runtime_run_id: failedRunId,
        lcsp_boundary_name: "assessment_root_requested",
        lc_agent_name: "lcsp-assessment-root",
        rule_set_version_id: sepCase.ruleSetVersionId,
        repository_snapshot_id: sepCase.repositorySnapshotId,
        repository_commit: sepCase.repositoryCommit,
      };

      await checkpointDbClient.query(
        `INSERT INTO "checkpoints"("thread_id", "checkpoint_ns", "checkpoint_id", "checkpoint", "metadata")
         VALUES ($1, '', $2, $3::jsonb, $4::jsonb)`,
        [
          sepState.thread,
          checkpointId,
          JSON.stringify({ id: checkpointId, ts: checkpointTs }),
          JSON.stringify(validMetadata),
        ],
      );

      // 1. Valid recovery with matching pins:
      const claimSuccess = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimSuccess.status, 200);
      eq(
        claimSuccess.body.data.resumeCheckpointId,
        checkpointId,
        "API successfully recovered null checkpoint pointer from separate database",
      );
      eq(claimSuccess.body.data.recoveredExecution, false);

      // 2. Mismatched commit pin rejects recovery (fail closed):
      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      await checkpointDbClient.query(
        `UPDATE "checkpoints" SET metadata = metadata || '{"repository_commit": "0000000000000000000000000000000000000000"}'::jsonb WHERE "checkpoint_id"=$1`,
        [checkpointId],
      );
      const claimMismatchedCommit = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimMismatchedCommit.status, 200);
      eq(
        claimMismatchedCommit.body.data.resumeCheckpointId,
        null,
        "API rejected separate checkpoint with mismatched commit pin",
      );

      // 3. Missing rule set pin in checkpoint rejects recovery:
      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      await checkpointDbClient.query(
        `UPDATE "checkpoints" SET metadata = (metadata - 'rule_set_version_id') || $1::jsonb WHERE "checkpoint_id"=$2`,
        [
          JSON.stringify({ repository_commit: sepCase.repositoryCommit }),
          checkpointId,
        ],
      );
      const claimMissingPin = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimMissingPin.status, 200);
      eq(
        claimMissingPin.body.data.resumeCheckpointId,
        null,
        "API rejected separate checkpoint with missing rule set pin",
      );

      // 4. Cross-assessment mismatch rejects recovery:
      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      await checkpointDbClient.query(
        `UPDATE "checkpoints" SET metadata = metadata || $1::jsonb WHERE "checkpoint_id"=$2`,
        [
          JSON.stringify({
            assessment_id: randomUUID(),
            rule_set_version_id: sepCase.ruleSetVersionId,
          }),
          checkpointId,
        ],
      );
      const claimWrongAssessment = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimWrongAssessment.status, 200);
      eq(
        claimWrongAssessment.body.data.resumeCheckpointId,
        null,
        "API rejected separate checkpoint with wrong assessment_id",
      );

      // 5. Wrong thread rejects recovery:
      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      await checkpointDbClient.query(
        `UPDATE "checkpoints" SET "thread_id" = $1, metadata = $2::jsonb WHERE "checkpoint_id"=$3`,
        [randomUUID(), JSON.stringify(validMetadata), checkpointId],
      );
      const claimWrongThread = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimWrongThread.status, 200);
      eq(
        claimWrongThread.body.data.resumeCheckpointId,
        null,
        "API rejected separate checkpoint with wrong thread",
      );

      // 6. Missing checkpoint row returns null:
      await checkpointDbClient.query(
        `DELETE FROM "checkpoints" WHERE "checkpoint_id"=$1`,
        [checkpointId],
      );
      await q(
        `UPDATE "AssessmentRuntime" SET "executionState"='FAILED', "checkpointId"=NULL, "currentExecutionId"=$1, "leaseToken"=NULL, "leaseExpiresAt"=NULL WHERE "assessmentId"=$2`,
        [failedExecutionId, sep],
      );
      const claimDeleted = await http(
        "POST",
        `/internal/assessment-runtime/${sep}/claim`,
        undefined,
        undefined,
        true,
      );
      eq(claimDeleted.status, 200);
      eq(
        claimDeleted.body.data.resumeCheckpointId,
        null,
        "API returned null when separate checkpoint is deleted",
      );
    } finally {
      await checkpointDbClient.end();
    }

    console.log(
      JSON.stringify({
        gate: "SEPARATE_CHECKPOINT_DATABASE",
        apiCheckpointTable: null,
        nativeDatabase: process.env.LCSP_TEST_CHECKPOINT_DATABASE,
        result: "PASS",
        model: "SCRIPTED",
      }),
    );
  }
} finally {
  await stop();
}
