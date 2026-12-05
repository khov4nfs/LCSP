import assert from "node:assert/strict";
import { it as test } from "@jest/globals";
import { HttpException } from "@nestjs/common";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { localizedHttpFixture } from "./support/localized-http.fixture.js";
import { createHash } from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  assessmentEventsPageSchema,
  ruleAuditCatalogSchema,
  ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION,
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_DOMAIN_ERROR_CODES,
} from "@lcsp/contracts/assessment-domain";
import { assessmentFinalReportArtifactVersionedSchema } from "@lcsp/contracts/assessment-report";
import { AssessmentReportLoader } from "../src/modules/assessment/infrastructure/persistence/assessment-report.loader.js";
import { decisionFingerprint } from "../src/modules/assessment/domain/decision-fingerprint.js";
import type { DecisionFingerprintEntry } from "../src/modules/assessment/domain/decision-fingerprint.js";
import { chunkedManifestSchema } from "../src/platform/storage/artifact-storage.service.js";
import { report as v2Report } from "./support/localized-report.fixture.js";
let fixtureId = 100;
const randomUUID = () =>
  `00000000-0000-4000-8000-${String(fixtureId++).padStart(12, "0")}`;
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  ASSESSMENT_ACTIVITY_KINDS,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS,
  ASSESSMENT_AUDIT_MODES,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "@lcsp/contracts/assessment-domain";
import { ListAssessmentEventsHandler } from "../src/modules/assessment/application/queries/list-assessment-events/list-assessment-events.handler.js";
import { ListAssessmentEventsQuery } from "../src/modules/assessment/application/queries/list-assessment-events/list-assessment-events.query.js";
import { AssessmentRuleAuditService } from "../src/modules/assessment/application/services/assessment-rule-audit.service.js";

const problem = (error: unknown) => {
  assert.ok(error instanceof HttpException);
  return z
    .object({
      problem: z.object({
        code: z.string(),
        meta: z.object({ state: z.string() }).optional(),
      }),
    })
    .parse(error.getResponse()).problem;
};

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const owner = "read-boundary-owner";

async function setup(version: string) {
  const v2 = v2Report();
  const entries: DecisionFingerprintEntry[] = v2.ruleDetails.map((rule) => {
    assert.notEqual(
      rule.decision,
      undefined,
      "V2 fixture must contain each accepted decision",
    );
    return {
      decisionId: rule.decisionId,
      decisionRevision: rule.decisionRevision,
      decision: rule.decision,
    };
  });
  v2.decisionFingerprint = decisionFingerprint(entries);
  const report =
    version === "V2"
      ? v2
      : {
          schemaVersion: ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION,
          artifactId: v2.artifactId,
          assessmentId: v2.assessmentId,
          kind: ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT,
          pins: {
            ruleSetVersionId: v2.pins.ruleSetVersionId,
            repositorySnapshotId: v2.pins.repositorySnapshotId,
            repositoryScanJobId: v2.pins.repositoryScanJobId,
            repositoryCommit: v2.pins.repositoryCommit,
          },
          caseRevision: 1,
          decisionFingerprint: decisionFingerprint([]),
          summary: "Report narrative",
          findings: [],
          provenance: {
            evidenceIds: [],
            factIds: [],
            searchCoverageEvidenceIds: [],
          },
        };
  const canonical = assessmentFinalReportArtifactVersionedSchema.parse(report);
  const bytes = JSON.stringify(canonical);
  const db = {
    repositorySnapshot: {
      findFirst: () => Promise.resolve(null),
      findUnique: () => Promise.resolve(null),
    },
    assessmentArtifact: {
      // Why: The report loader uses an owner-scoped findFirst query; the double must expose that same read boundary.
      findFirst: (query?: {
        where?: {
          artifactId?: string;
          assessmentId?: string;
          assessmentCase?: { assessment?: { ownerId?: string } };
        };
      }) =>
        Promise.resolve(
          query?.where &&
            (query.where.artifactId !== report.artifactId ||
              query.where.assessmentId !== report.assessmentId ||
              query.where.assessmentCase?.assessment?.ownerId !== owner)
            ? null
            : {
                ...report,
                lifecycleState: "ACTIVE",
                ruleSetVersionId: report.pins.ruleSetVersionId,
                repositorySnapshotId: report.pins.repositorySnapshotId,
                repositoryCommit: report.pins.repositoryCommit,
                contentSha256: `sha256:${hash(bytes)}`,
                sizeBytes: Buffer.byteLength(bytes),
                storageRef: JSON.stringify({
                  artifact_id: report.artifactId,
                  total_size: Buffer.byteLength(bytes),
                  hash: hash(bytes),
                  chunks: ["chunk-0"],
                }),
                assessmentCase: {
                  ...report.pins,
                  caseRevision: 1,
                  assessment: { lifecycleState: "COMPLETE", ownerId: owner },
                },
              },
        ),
    },
    complianceRuleSetVersion: {
      findUnique: () =>
        Promise.resolve({
          id: v2.pins.ruleSetVersionId,
          version: v2.pins.ruleSetVersion,
          ruleSetDigest: v2.pins.ruleSetDigest,
          legalSourceVersion: {
            id: v2.pins.legalSourceVersionId,
            version: v2.pins.legalSourceVersion,
          },
        }),
    },
  };
  const createLoader = () =>
    new AssessmentReportLoader(
      db as never,
      { readAndReconstruct: () => Promise.resolve(bytes) } as never,
    );
  const input = {
    assessmentId: report.assessmentId,
    artifactId: report.artifactId,
    sessionUserId: owner,
    subjectRole: AUTH_USER_ROLES.customer,
    correlationId: "canonical-report-contract",
  };
  return { db, report: canonical, bytes, input, createLoader };
}

for (const version of ["V1", "V2"] as const)
  test(`${version}: authorized HTTP downloads return original bytes for either locale`, async () => {
    const f = await setup(version);
    const api = await localizedHttpFixture({
      ownerId: owner,
      report: f.createLoader(),
    });
    try {
      for (const locale of ["en", "vi"]) {
        const response = await api.get(
          `/assessments/${f.input.assessmentId}/artifacts/${f.input.artifactId}/download`,
          locale,
        );
        assert.equal(response.status, 200);
        assert.equal(response.text, f.bytes);
        assert.equal(response.headers.etag, `"${hash(f.bytes)}"`);
        assert.equal(
          response.headers["x-lcsp-source-artifact-sha256"],
          hash(f.bytes),
        );
      }
    } finally {
      await api.close();
    }
  });

test("V2 PDF is generated from the verified original report for either locale", async () => {
  const f = await setup("V2");
  const api = await localizedHttpFixture({
    ownerId: owner,
    report: f.createLoader(),
  });
  try {
    for (const locale of ["en", "vi"]) {
      const response = await api.get(
        `/assessments/${f.input.assessmentId}/artifacts/${f.input.artifactId}/report.pdf`,
        locale,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers["content-type"], "application/pdf");
      assert.equal(
        response.headers["x-lcsp-source-artifact-sha256"],
        hash(f.bytes),
      );
      assert.equal(response.body.subarray(0, 4).toString("ascii"), "%PDF");
    }
  } finally {
    await api.close();
  }
});

test("canonical report corruption rejects before serving stored bytes", async () => {
  const f = await setup("V1");
  const original = f.db.assessmentArtifact.findFirst;
  f.db.assessmentArtifact.findFirst = async (...args) => {
    const row = await original(...args);
    return row ? { ...row, contentSha256: `sha256:${"0".repeat(64)}` } : null;
  };
  await assert.rejects(f.createLoader().load(f.input));
});

test("foreign report owner cannot read the original artifact", async () => {
  const f = await setup("V1");
  await assert.rejects(
    f.createLoader().load({ ...f.input, sessionUserId: "foreign" }),
    (error: unknown) =>
      error instanceof HttpException && error.getStatus() === 404,
  );
});

test("a report with matching storage hash but incorrect decision fingerprint is rejected", async () => {
  const f = await setup("V2");
  const corrupt = JSON.stringify({
    ...f.report,
    decisionFingerprint: `sha256:${"0".repeat(64)}`,
  });
  const row = await f.db.assessmentArtifact.findFirst();
  assert.ok(row);
  const manifest = chunkedManifestSchema.parse(JSON.parse(row.storageRef));
  f.db.assessmentArtifact.findFirst = () =>
    Promise.resolve({
      ...row,
      contentSha256: `sha256:${hash(corrupt)}`,
      sizeBytes: Buffer.byteLength(corrupt),
      storageRef: JSON.stringify({
        ...manifest,
        hash: hash(corrupt),
        total_size: Buffer.byteLength(corrupt),
      }),
    });
  const loader = new AssessmentReportLoader(
    f.db as never,
    { readAndReconstruct: () => Promise.resolve(corrupt) } as never,
  );
  await assert.rejects(
    loader.load({ ...f.input }),
    (error: unknown) =>
      problem(error).code ===
      ASSESSMENT_DOMAIN_ERROR_CODES.FINAL_REPORT_INVALID,
  );
});

test("event history uses the same original payloads and cursors for both locales", async () => {
  const assessmentId = randomUUID();
  const threadId = randomUUID();
  const rows = [1, 2].map((sequence) => ({
    eventId: randomUUID(),
    assessmentId,
    threadId,
    sequence,
    timestamp: new Date("2026-11-08T00:00:00Z"),
    eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
    actorType: ASSESSMENT_EVENT_ACTOR_TYPES.RUNTIME,
    executionId: randomUUID(),
    parentExecutionId: null,
    taskId: null,
    toolCallId: null,
    tokenUsage: null,
    technicalDetailsRef: null,
    payload: {
      kind: ASSESSMENT_ACTIVITY_KINDS.MODEL,
      labelKey: ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.MODEL_STEP_COMPLETED,
      summary: `Analysis ${sequence}`,
    },
  }));
  const original = structuredClone(rows);
  const db = {
    assessment: {
      findFirst: ({ where }: { where: { id: string; ownerId: string } }) =>
        Promise.resolve(
          where.id === assessmentId && where.ownerId === owner
            ? { id: assessmentId }
            : null,
        ),
    },
    assessmentEvent: {
      findMany: ({
        where,
        take,
      }: {
        where: { sequence: { gt: number } };
        take: number;
      }) =>
        Promise.resolve(
          rows.filter((row) => row.sequence > where.sequence.gt).slice(0, take),
        ),
    },
  };

  const handler = new ListAssessmentEventsHandler(db as never);
  const api = await localizedHttpFixture({ ownerId: owner, events: handler });
  try {
    for (const locale of ["en", "vi"]) {
      for (let after = 0; after < 2; after++) {
        const response = await api.get(
          `/assessments/${assessmentId}/events?afterSequence=${after}&limit=1`,
          locale,
        );
        assert.equal(response.status, 200);
        const data = assessmentEventsPageSchema.parse(
          JSON.parse(response.text).data,
        );
        assert.equal(data.hasMore, after === 0);
        assert.equal(data.nextAfterSequence, after + 1);
        assert.equal(data.events[0].eventId, rows[after].eventId);
        assert.deepEqual(data.events[0].payload, rows[after].payload);
      }
    }
    assert.equal(JSON.stringify(rows), JSON.stringify(original));
    await assert.rejects(
      handler.execute(
        new ListAssessmentEventsQuery(
          assessmentId,
          "foreign",
          AUTH_USER_ROLES.customer,
          { afterSequence: 0, limit: 1 },
          "foreign",
        ),
      ),
    );
  } finally {
    await api.close();
  }
});

test("paged rule catalog uses only pinned originals even when the client requests a locale", async () => {
  const assessmentId = randomUUID();
  const ruleSetVersionId = randomUUID();
  const rules = [1, 2].map((n) => ({
    assessmentRuleId: `rule-${n}`,
    assessmentRuleVersion: "v1",
    contentDigest: `rule-digest-${n}`,
    concept: `Rule ${n}`,
    legalIntent: `Intent ${n}`,
    legalRequirementLinks: [
      {
        legalRequirement: {
          legalRequirementId: `req-${n}`,
          contentDigest: `requirement-digest-${n}`,
          title: `Requirement ${n}`,
          provenance: [{ documentId: "LAW", locator: `article-${n}` }],
        },
      },
    ],
  }));
  const memberships = rules.map((rule, ordinal) => ({
    ...rule,
    ordinal,
    groupId: RULE_CATALOG_GROUP_IDS.AI_RISK_MANAGEMENT_ASSURANCE,
    taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION,
    ...RULE_CATALOG_GROUP_DEFINITIONS.AI_RISK_MANAGEMENT_ASSURANCE,
    rationaleEn: "Fixture reviewed membership",
    rationaleVi: "Phân nhóm fixture",
    actor: "DEVELOPER",
    lifecycleStage: "DEVELOPMENT",
    sourceReferences: [
      { documentId: "LAW", locator: `article-${ordinal + 1}` },
    ],
  }));
  const domainCase = {
    auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
    auditRequestRevision: 0,
    ruleSetVersionId,
    repositorySnapshotId: randomUUID(),
    repositoryCommit: "a".repeat(40),
  };
  const db = {
    $queryRaw: () => Promise.resolve([1]),
    $transaction: (
      fn: (client: Prisma.TransactionClient) => Promise<unknown>,
    ) => Promise.resolve(fn(db as never)),
    assessment: {
      findUnique: () => Promise.resolve({ ownerId: owner, domainCase }),
    },
    complianceRuleSetVersion: {
      findUnique: () =>
        Promise.resolve({
          id: ruleSetVersionId,
          ruleSetDigest: "digest",
        }),
    },
    assessmentRule: {
      count: () => Promise.resolve(rules.length),
      findMany: (input: { select?: object; skip: number; take: number }) =>
        Promise.resolve(
          input.select
            ? rules
            : rules.slice(input.skip, input.skip + input.take),
        ),
    },
    assessmentRuleAuditItem: { findMany: () => Promise.resolve([]) },
    assessmentDecisionCoverage: { findMany: () => Promise.resolve([]) },
    assessmentHumanRequest: { findMany: () => Promise.resolve([]) },
    assessmentRuleAuditRequest: { findFirst: () => Promise.resolve(null) },
    ruleCatalogGroupMembership: {
      findMany: () => Promise.resolve(memberships),
    },
  };

  const service = new AssessmentRuleAuditService(
    db as never,
    {} as never,
    {} as never,
    { write: () => Promise.resolve() } as never,
  );
  const api = await localizedHttpFixture({ ownerId: owner, catalog: service });
  try {
    for (const locale of ["en", "vi"]) {
      for (let offset = 0; offset < rules.length; offset++) {
        const response = await api.get(
          `/assessments/${assessmentId}/rules?offset=${offset}&limit=1`,
          locale,
        );
        assert.equal(response.status, 200);
        const data = ruleAuditCatalogSchema.parse(
          JSON.parse(response.text).data,
        );
        const rule = data.rules[0];
        assert.equal(data.ruleSetVersionId, ruleSetVersionId);
        assert.equal(data.nextOffset, offset === 0 ? 1 : null);
        assert.deepEqual(
          data.groups[0].ruleIds,
          rules.map((row) => row.assessmentRuleId),
        );
        assert.equal(rule.concept, rules[offset].concept);
        assert.equal(
          rule.assessmentRuleVersion,
          rules[offset].assessmentRuleVersion,
        );
        assert.equal(
          rule.legalRequirements[0].title,
          rules[offset].legalRequirementLinks[0].legalRequirement.title,
        );
      }
    }
  } finally {
    await api.close();
  }
});
