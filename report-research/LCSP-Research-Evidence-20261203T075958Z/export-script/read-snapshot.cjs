/* Read the canonical LCSP tables once under one repeatable-read snapshot. No model,
   live provider, worker, or application state transition is invoked. */
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const [repo, destination, assessmentId] = process.argv.slice(2);
const { Client } = createRequire(path.join(repo, "apps/api/package.json"))("pg");

function clean(value, location = "") {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => clean(item, location));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (/^(?:leaseToken|executionLeaseToken|idempotencyKey|.*(?:password|apikey|accessToken|refreshToken|sessionToken|authorization|privateKey|credential|secret|cookie|providerSignature|ownerId|userId|actorId|approvedBy|submittedBy|createdBy|requestedBy|reviewedBy|walletId|chainOfThought|reasoningContent|systemPrompt|rawPrompt|promptMessages))$/i.test(key.replace(/[_-]/g, ""))) continue;
      out[key] = clean(item, location + "/" + key);
    }
    return out;
  }
  if (typeof value !== "string") return value;
  return value
    .replace(/(?:postgres(?:ql)?|redis|amqps?):\/\/[^\s"'<>]+/gi, "[REDACTED_CONNECTION]")
    .replace(/(https?:\/\/)[^\s/"'<>]+:[^\s@"'<>]+@/gi, "$1[REDACTED]@")
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]{12,}=?/gi, "Bearer [REDACTED]")
    .replace(/\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?|xox[baprs]-|AKIA)[A-Za-z0-9_\-]{16,}\b/g, "[REDACTED_CREDENTIAL]")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_SESSION]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED_EMAIL]")
    .replace(/\/(?:home|Users)\/[^/\s"']+/g, "/[REDACTED_HOME]")
    .replace(/([?&](?:token|key|secret|signature|password)=)[^&#\s"']+/gi, "$1[REDACTED]");
}

async function main() {
  // The operator supplies a dedicated local read target through the process environment.
  const connectionString = process.env.LCSP_RESEARCH_DB_URL;
  const url = new URL(connectionString);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) throw new Error("Local snapshot required");
  const db = new Client({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 30000 });
  const records = {};
  const gaps = {};
  await db.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    async function read(name, sql, args = []) {
      await db.query("SAVEPOINT evidence_read");
      try {
        records[name] = clean((await db.query(sql, args)).rows);
        await db.query("RELEASE SAVEPOINT evidence_read");
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT evidence_read");
        await db.query("RELEASE SAVEPOINT evidence_read");
        gaps[name] = { status: "NOT_AVAILABLE", pgCode: error.code ?? "QUERY_ERROR" };
        records[name] = [];
      }
      return records[name];
    }
    async function table(name, column, values, select = "t.*") {
      return read(name, `SELECT ${select} FROM "${name}" t WHERE t."${column}"::text=ANY($1::text[]) ORDER BY to_jsonb(t)::text`, [values]);
    }
    const scope = await read("scope", `
      SELECT DISTINCT c."assessmentId"
      FROM "AssessmentCase" c
      WHERE c."assessmentId"=$1 OR (
        EXISTS (SELECT 1 FROM "RepositorySnapshot" s WHERE s.id=c."repositorySnapshotId" AND lower(s."repositoryFullName")='khov4nfs/lcsp')
        AND NOT EXISTS (SELECT 1 FROM "AssessmentCaseRepository" r WHERE r."assessmentId"=c."assessmentId" AND lower(r."repositoryFullName")<>'khov4nfs/lcsp')
      ) ORDER BY 1`, [assessmentId]);
    const assessments = scope.map((row) => row.assessmentId);
    if (!assessments.includes(assessmentId)) throw new Error("Priority assessment unavailable");
    const pins = await table("AssessmentCaseRepository", "assessmentId", assessments,
      't."assessmentId",t."repositoryKey",t.ordinal,t."repositoryFullName",t."repositorySnapshotId",t."repositoryScanJobId",t."repositoryCommit",t."sourcePathPrefix",t."pinnedAt"');
    const repository = await table("RepositorySnapshot", "assessmentId", assessments,
      't.id,t."assessmentId",t."repositoryFullName",t.branch,t.ref,t."commitSha",t.status,t."createdAt"');
    if (pins.some((row) => row.repositoryFullName.toLowerCase() !== "khov4nfs/lcsp") ||
      repository.some((row) => row.repositoryFullName.toLowerCase() !== "khov4nfs/lcsp")) throw new Error("Mixed repository authority");
    const cases = await table("AssessmentCase", "assessmentId", assessments, 'to_jsonb(t) AS record');
    const ruleSets = cases.map(({record}) => record.ruleSetVersionId).filter(Boolean);
    const selectedRuleSets = await table("ComplianceRuleSetVersion", "id", ruleSets);
    const versions = [...new Set(selectedRuleSets.map((row) => row.legalSourceVersionId))];
    if (!versions.length) throw new Error("No historical legal-source pins");
    const relatedRuleSets = await table("ComplianceRuleSetVersion", "legalSourceVersionId", versions);
    const setIds = relatedRuleSets.map((row) => row.id);
    await table("Assessment", "id", assessments, 't.id,t."lifecycleState",t."lifecycleRevision",t."blockerReason",t."createdAt",t."updatedAt"');
    const names = [
      "AssessmentRuleAuditRequest", "AssessmentDecisionCoverage", "AssessmentRuleDecision",
      "AssessmentEvidence", "AssessmentCaseFact", "AssessmentHumanRequest",
      "AssessmentHumanRequestDependency", "AssessmentHumanFactProposal",
      "AssessmentFactNeed", "AssessmentCaseFactEvidence", "AssessmentDecisionFactDependency",
      "AssessmentDecisionEvidenceDependency", "AssessmentRepositoryDiscovery",
      "AssessmentRepositoryDiscoveryExpansion", "AssessmentDiscoveryRun",
      "AssessmentDiscoveryInterviewProposal", "AssessmentEvent", "RepositoryScanJob",
      "AssessmentRootAdmissionRequest", "AssessmentRootExecutionSlot"
    ];
    for (const name of names) await table(name, "assessmentId", assessments);
    const runtime = await table("AssessmentRuntime", "assessmentId", assessments, `t."assessmentId",t."threadId",t."rootAgentVersion",t."checkpointNamespace",t."checkpointId",t."currentExecutionId",t."currentAuditRequestId",t."executionState",t."leaseExpiresAt",COALESCE(t."leaseExpiresAt">now(),false) AS "hasLiveLease",t."eventSequence",t."startedAt",t."lastResumedAt",t."updatedAt"`);
    const requests = records.AssessmentRuleAuditRequest.map((row) => row.requestId);
    await table("AssessmentRuleAuditItem", "requestId", requests);
    const threadIds = [...new Set([...requests, ...runtime.map((row) => row.threadId)].filter(Boolean))];
    // Metadata only. LangGraph messages, serialized checkpoint state and blobs can contain personal data or hidden reasoning.
    await read("checkpoints", `SELECT thread_id,checkpoint_ns,checkpoint_id,parent_checkpoint_id,
      checkpoint->>'ts' AS "recordedTimestamp",metadata->>'source' AS source,metadata->>'step' AS step
      FROM checkpoints WHERE thread_id=ANY($1::text[]) ORDER BY thread_id,checkpoint_id`, [threadIds]);
    for (const name of ["LegalSourceVersion","LegalSourceDocument","LegalDocumentChunk","LegalDocumentMaterialization","LegalDocumentNode","LegalDocumentReference","LegalDocumentChunkNode","LegalSourceActivationRecord"]) {
      await table(name, name === "LegalSourceVersion" ? "id" : "legalSourceVersionId", versions);
    }
    await table("LegalSource","id",[...new Set(records.LegalSourceVersion.map((row) => row.legalSourceId))]);
    const runs = await table("RuleSetPreparationRun", "legalSourceVersionId", versions);
    const prepIds = runs.map((row) => row.id);
    for (const name of ["PreparationRuleResult","RuleSetPreparationClaimInventory","RuleSetPreparationAuthoringDraft","RuleSetPreparationReviewFrontier","RuleSetPreparationSourceReview","RuleSetPreparationScopeReview"]) await table(name,"preparationRunId",prepIds);
    await table("SelectedRuleScopeAuthorization","legalSourceVersionId",versions);
    for (const name of ["LegalRequirement","LegalRequirementProvenance","LegalRequirementContextRelation","LegalRequirementClaimBinding","AssessmentRule","AssessmentRuleLegalRequirement","LegalSemanticGraph","LegalSemanticClaim","LegalSemanticClaimSource","LegalSemanticClaimRelation","ComplianceRuleSetActivationRecord","RuleCatalogGroupingProposal"]) await table(name,"ruleSetVersionId",setIds);
    await table("ComplianceRuleSetReactivationRecord","targetRuleSetVersionId",setIds);
    const journal = await read("AssessmentRuntimeEvent", `SELECT t.* FROM "AssessmentRuntimeEvent" t WHERE "assessmentId"=ANY($1::text[]) OR "preparationRunId"=ANY($2::text[]) ORDER BY "createdAt",id`,[assessments,prepIds]);
    const traceRunIds = [...new Set([...prepIds,...journal.map((row) => row.runId),...records.AssessmentRootExecutionSlot.map((row) => row.runId)].filter(Boolean))];
    const admissions = await read("BillableInvocationAdmission", `SELECT id,"invocationId","assessmentId","preparationRunId","runId","agentRole","operationType","requestedModel","resolvedProvider","resolvedModel","runtimePolicyVersion","rolloutMode","debitMode","appliedMaxOutputTokens","attemptOrdinal","state","admittedAt","consumedAt","settledAt","chargedMicrocredits" FROM "BillableInvocationAdmission" WHERE "assessmentId"=ANY($1::text[]) OR "preparationRunId"=ANY($2::text[]) ORDER BY "admittedAt",id`,[assessments,prepIds]);
    const usage = await read("LlmUsageEvent", `SELECT t.* FROM "LlmUsageEvent" t WHERE "assessmentId"=ANY($1::text[]) OR "runId"=ANY($2::text[]) OR "admissionId"::text=ANY($3::text[]) ORDER BY "occurredAt",id`,[assessments,traceRunIds,admissions.map((row)=>row.id)]);
    const invocationIds = [...new Set([...usage,...admissions].map((row)=>row.invocationId).filter(Boolean))];
    await table("ModelUsageReceipt","invocationId",invocationIds);
    await table("ModelOutputEvaluation","invocationId",invocationIds);
    await table("BillingReconciliationCase","admissionId",admissions.map((row)=>row.id),
      't.id,t."admissionId",t.state,t."createdAt"');
    await read("OutboxMessage", `SELECT id,"aggregateId","eventType",status,attempts,"lastAttemptAt","nextAttemptAt","publishedAt","createdAt" FROM "OutboxMessage" WHERE "aggregateId"=ANY($1::text[]) ORDER BY "createdAt",id`,[[...assessments,...prepIds]]);
    // Keep event envelopes and observable action metadata; arbitrary tool outputs and journal reasoning are withheld.
    records.AssessmentRuntimeEvent = journal.map(({summary, inputSummaryJson, outputSummaryJson, errorSummary, ...event}) => ({
      ...event, summary: typeof summary === "string" && summary.length < 2000 ? summary : null,
      input: eventFields(inputSummaryJson),
      stream: (() => {
        const {text, data, ...envelope} = outputSummaryJson?.agentStreamEvent ?? {};
        return Object.keys(envelope).length ? {...envelope, data: eventFields(data)} : null;
      })(),
      errorRecorded: Boolean(errorSummary), detailPolicy: "ALLOWLISTED_OBSERVABLE_FIELDS",
    }));
    const [snapshot] = await read("snapshot", "SELECT now() AS timestamp, current_setting('transaction_read_only') AS mode");
    if (snapshot?.mode !== "on") throw new Error("Transaction guard failed");
    await db.query("ROLLBACK");
    fs.writeFileSync(destination, JSON.stringify({records,gaps,snapshot}), {mode:0o600,flag:"wx"});
    console.log(JSON.stringify({snapshot,counts:Object.fromEntries(Object.entries(records).map(([key,rows])=>[key,rows.length])),gaps}));
  } finally {
    await db.end();
  }
}

function eventFields(value) {
  return Object.fromEntries(Object.entries(value && !Array.isArray(value) ? value : {}).filter(([key]) =>
    /^(?:agent|role|agent_name|provider|model|model_name|route|event|event_type|stage|reason_code|failure_code|error_code|status|skill_id|skill_sha256|task_id|run_id|tool_call_id|checkpoint_id|parent_execution_id|invocation_id|duration_ms|count|attempt|query|path|locator|start_line|end_line|repository_commit|bundle_id|instruction_bundle_sha256|harness_sha256|harness_version|prompt_sha256|activity_kind|source_event|runtimeRunId|result_revision|provider_error_code|error_type|protocol|agent_role|model_step_id|operation_type|elapsed_seconds|timeout_seconds|usage|fallback_used|route_ordinal|provider_attempts|durability|selected_attempt|execution_state|draft_preview|outcome|error_class|retryability|attempt_ordinal|fallback_eligibility|requirement_count|assessment_rule_count|result_count|target)$/i.test(key)));
}

main().catch((error) => { console.error(error.code ?? error.message); process.exitCode = 1; });
