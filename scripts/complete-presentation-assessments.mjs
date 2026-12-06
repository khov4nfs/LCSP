import { resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  assessmentFinalReportV2Schema,
  ASSESSMENT_REPORT_REFERENCE_ORIGINS,
} from "@lcsp/contracts/assessment-report";
import { assessmentEventSchema } from "@lcsp/contracts/assessment";
import { decisionFingerprint } from "@lcsp/api/operations";
import { ArtifactStorageService } from "@lcsp/api/operations";
import { AssessmentReportLoader } from "@lcsp/api/operations";
const DIR = "reports/presentation-activity-local",
  SOURCE = "SYNTHETIC_PRESENTATION_2026";
const uuid = (key) => {
  const h = createHash("sha256")
    .update(`${SOURCE}:completion:${key}`)
    .digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
/**
 * Business purpose: Publish internally consistent synthetic completion reports for the isolated local presentation cohort.
 * Business rules:
 * - Local lcsp_local only; exactly 110 manifest-owned assessments are selected and financial history is immutable.
 * - Reports explicitly describe assumed scenario outcomes, not verified repository controls or legal advice; credentials are revoked and contain no usable secret.
 * - Existing schema, storage integrity and database lifecycle guards remain enabled throughout publication.
 * Execution flow:
 * 1. Load actual rule/source metadata and public repository references. 2. Validate scenario reports. 3. Store immutable report bytes.
 * 4. Insert historical scenario pins and decisions, activate artifacts and complete assessments atomically. 5. Re-read every report through the production loader.
 * Failure cases:
 * - Nonlocal target, prior artifacts, invalid contracts or database guards abort without partial database publication.
 * Side effects:
 * - Creates explicitly synthetic historical metadata and local report chunks; never calls a model, authenticates to repositories, sends mail or changes wallets.
 */
async function main() {
  process.loadEnvFile(".env");
  const target = new URL(process.env.DATABASE_URL);
  if (
    !["127.0.0.1", "localhost"].includes(target.hostname) ||
    target.pathname !== "/lcsp_local"
  )
    throw Error("Local database required");
  // The API runs with apps/api as cwd; resolve relative storage identically for seed publication.
  process.env.LCSP_ARTIFACT_STORAGE_PATH = resolve(
    "apps/api",
    process.env.LCSP_ARTIFACT_STORAGE_PATH ?? "tmp/lcsp-storage",
  );
  const { PrismaService } = await import("@lcsp/api/operations");
  const p = new PrismaService(),
    storage = new ArtifactStorageService();
  try {
    const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, "utf8")),
      scenario = JSON.parse(
        readFileSync(`${DIR}/assessment-scenarios.json`, "utf8"),
      ),
      repos = JSON.parse(
        readFileSync("scripts/data/presentation-repositories.json", "utf8"),
      );
    const chosen = scenario.plans.slice(0, 110),
      ids = chosen.map((x) => x.assessmentId);
    if (
      await p.assessmentArtifact.count({ where: { assessmentId: { in: ids } } })
    )
      throw Error("Completion cohort already has artifacts");
    const assessments = await p.assessment.findMany({
      where: { id: { in: ids } },
      include: { domainCase: { include: { facts: true } }, runtime: true },
    });
    const rs = await p.complianceRuleSetVersion.findUniqueOrThrow({
      where: { id: assessments[0].domainCase.ruleSetVersionId },
      include: {
        legalSourceVersion: true,
        assessmentRules: {
          include: {
            legalRequirementLinks: { include: { legalRequirement: true } },
          },
        },
        provenance: true,
      },
    });
    const all = [];
    for (const plan of chosen) {
      const a = assessments.find((x) => x.id === plan.assessmentId),
        repo = repos.find((r) => r.fullName === plan.repository),
        snapshotId = uuid("snapshot:" + a.id),
        scanId = uuid("scan:" + a.id),
        artifactId = uuid("artifact:" + a.id),
        connectionId = uuid("connection:" + a.id),
        credentialId = uuid("credential:" + a.ownerId + repo.platform),
        stamp = new Date(new Date(a.createdAt).getTime() + 45 * 60000),
        commit = repo.referenceCommit;
      if (!commit) throw Error("Missing public commit");
      const reportFacts = a.domainCase.facts.map((f) => ({
        factId: f.factId,
        caseRevision: f.caseRevision,
        kind: f.kind,
        authority: f.authority,
        statement: f.statement,
        evidenceIds: [],
      }));
      const refs = reportFacts
        .filter((f) => f.caseRevision === 3)
        .map((f) => ({
          type: "CONFIRMED_FACT",
          factId: f.factId,
          caseRevision: f.caseRevision,
        }));
      const requirements = new Map();
      const details = [],
        decisions = [];
      for (const ruleId of plan.selectedRuleIds) {
        const r = rs.assessmentRules.find((r) => r.assessmentRuleId === ruleId),
          decisionId = uuid("decision:" + a.id + ruleId);
        if (!r) throw Error("Rule missing");
        let sourceRefs = [];
        const linked = r.legalRequirementLinks.map((x) => x.legalRequirement);
        for (const l of linked) {
          const prov = rs.provenance.filter(
            (v) => v.legalRequirementRowId === l.id,
          );
          const sources = prov.map((v) => ({
            legalSourceVersionId: v.legalSourceVersionId,
            legalSourceVersion: rs.legalSourceVersion.version,
            documentId: v.documentId,
            locator: v.locator,
            contentSha256: v.contentSha256.startsWith("sha256:")
              ? v.contentSha256
              : "sha256:" + v.contentSha256,
          }));
          if (!sources.length) throw Error("Missing real source binding");
          sourceRefs.push(...sources);
          requirements.set(l.legalRequirementId, {
            legalRequirementId: l.legalRequirementId,
            title: l.title,
            proposition: l.proposition,
            applicabilityConditions: l.applicabilityConditions,
            qualifiers: l.qualifiers,
            exceptions: l.exceptions,
            nonRepositoryDuty: l.nonRepositoryDuty,
            coverageState: l.coverageState,
            sourceRefs: sources,
          });
        }
        const rationale =
          "Kết quả kỳ vọng trong kịch bản trình bày: giả định đơn vị thực hiện các biện pháp đã khai báo. Chưa kiểm chứng mã nguồn, môi trường triển khai hoặc hiệu lực thực tế của các biện pháp; không phải kết luận tuân thủ thực tế.";
        const criteria = r.criteria.map((c) => ({
          criterionId: c.criterionId,
          outcome: "MET",
          rationale,
          references: refs,
        }));
        const decision = {
          assessmentRuleId: r.assessmentRuleId,
          assessmentRuleVersion: r.assessmentRuleVersion,
          scopeId: "ASSESSMENT",
          ruleSetVersionId: rs.id,
          repositorySnapshotId: snapshotId,
          repositoryCommit: commit,
          caseRevision: 3,
          legalContextRefs: linked.map((l) => ({
            legalContextId: l.legalRequirementId,
          })),
          applicability: "APPLICABLE",
          compliance: "COMPLIANT",
          rationale,
          references: refs,
          criteria,
        };
        const record = {
          decisionId,
          assessmentId: a.id,
          ruleSetVersionId: rs.id,
          assessmentRuleId: ruleId,
          assessmentRuleVersion: r.assessmentRuleVersion,
          scopeId: "ASSESSMENT",
          decisionRevision: 1,
          state: "ACCEPTED",
          applicability: "APPLICABLE",
          compliance: "COMPLIANT",
          repositoryCommit: commit,
          caseRevision: 3,
          idempotencyKey: `${SOURCE}:decision:${a.id}:${ruleId}`,
          requestDigest: createHash("sha256")
            .update(JSON.stringify(decision))
            .digest("hex"),
          decision,
          createdAt: stamp,
        };
        decisions.push(record);
        details.push({
          assessmentRuleId: ruleId,
          assessmentRuleVersion: r.assessmentRuleVersion,
          legalRequirementIds: linked.map((x) => x.legalRequirementId),
          concept: r.concept,
          legalIntent: r.legalIntent,
          applicabilityGuidance: r.applicabilityGuidance,
          criteria: r.criteria.map((c) => ({
            criterionId: c.criterionId,
            statement: c.statement,
          })),
          decisionId,
          decisionRevision: 1,
          decision,
          decisionReferences: refs.map((reference) => ({
            origin: ASSESSMENT_REPORT_REFERENCE_ORIGINS.decision,
            reference,
          })),
          criteriaDecisions: criteria.map((c) => ({
            ...c,
            statement: r.criteria.find((x) => x.criterionId === c.criterionId)
              .statement,
            references: c.references.map((reference) => ({
              origin: ASSESSMENT_REPORT_REFERENCE_ORIGINS.criterion,
              reference,
            })),
          })),
          narrative: {
            summary: rationale,
            recommendations: [
              "Xác minh các biện pháp được khai báo bằng tài liệu và bằng chứng triển khai trước khi sử dụng kết quả cho quyết định thực tế.",
            ],
          },
          factIds: reportFacts.map((f) => f.factId),
          evidenceIds: [],
          sourceRefs,
        });
      }
      const report = assessmentFinalReportV2Schema.parse({
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V2",
        artifactId,
        assessmentId: a.id,
        kind: "FINAL_REPORT",
        identity: {
          repositorySnapshotId: snapshotId,
          repositoryCommit: commit,
        },
        pins: {
          legalSourceVersionId: rs.legalSourceVersion.id,
          legalSourceVersion: rs.legalSourceVersion.version,
          ruleSetVersionId: rs.id,
          ruleSetVersion: rs.version,
          ruleSetDigest: rs.ruleSetDigest,
          repositorySnapshotId: snapshotId,
          repositoryScanJobId: scanId,
          repositoryCommit: commit,
        },
        caseRevision: 3,
        decisionFingerprint: decisionFingerprint(details),
        legalRequirements: [...requirements.values()],
        ruleDetails: details,
        factIndex: reportFacts,
        evidenceIndex: [],
        outcomeSummary: {
          totalRules: details.length,
          applicableCompliant: details.length,
          applicableNonCompliant: 0,
          notApplicable: 0,
        },
        boundedNarrative: {
          summary: `Báo cáo kịch bản cho ${repo.fullName}: hoàn tất tổng hợp ${details.length} quy tắc theo các giả định nghiệp vụ đã ghi nhận.`,
          actionPlan: [
            "Rà soát quyền truy cập và thời hạn lưu giữ dữ liệu.",
            "Lưu tài liệu xác nhận của người phụ trách.",
            "Chạy đánh giá thực tế trước khi đưa ra kết luận pháp lý.",
          ],
          scopeLimitations: [
            "Dữ liệu tổng hợp phục vụ trình bày; không phải lượt đánh giá thực tế.",
            "Không có kiểm tra mã nguồn, truy cập credential, gọi provider hay xác nhận pháp lý trong kịch bản này.",
            "Commit là tham chiếu công khai được đọc tại thời điểm chuẩn bị, không xác nhận phiên bản đã triển khai trong quá khứ.",
          ],
        },
        publicationProvenance: {
          sourceManifestDigest: null,
          publishedAt: stamp.toISOString(),
        },
      });
      all.push({
        a,
        repo,
        plan,
        credentialId,
        connectionId,
        snapshotId,
        scanId,
        artifactId,
        stamp,
        commit,
        decisions,
        report,
      });
    }
    console.log(
      JSON.stringify({
        validatedReports: all.length,
        decisions: all.reduce((n, x) => n + x.decisions.length, 0),
      }),
    );
    if (!process.argv.includes("--apply")) return;
    // Storage writes are content-addressed and idempotent; orphan bytes cannot grant a published artifact if the DB transaction fails.
    for (const x of all)
      x.stored = await storage.writeImmutableArtifact(
        x.artifactId,
        JSON.stringify(x.report),
      );
    await p.$transaction(
      async (tx) => {
        const credentials = new Set();
        for (const x of all) {
          const {
            a,
            repo,
            credentialId,
            connectionId,
            snapshotId,
            scanId,
            stamp,
            commit,
            artifactId,
          } = x;
          if (!credentials.has(credentialId)) {
            await tx.providerCredential.create({
              data: {
                id: credentialId,
                provider: repo.platform === "GitLab" ? "GITLAB" : "GITHUB",
                ownerUserId: a.ownerId,
                providerLogin: "scenario-reference",
                providerAccountId: 0n,
                status: "REVOKED",
                isActive: false,
                currentVersion: 1,
                lastFailureCode: SOURCE,
                createdAt: a.createdAt,
                updatedAt: a.createdAt,
                revokedAt: a.createdAt,
              },
            });
            credentials.add(credentialId);
          }
          await tx.repositoryConnection.create({
            data: {
              id: connectionId,
              assessmentId: a.id,
              userId: a.ownerId,
              provider: repo.platform === "GitLab" ? "GITLAB" : "GITHUB",
              authenticationMode:
                repo.platform === "GitLab"
                  ? "GITLAB_CLI_CREDENTIAL"
                  : "GITHUB_CLI_CREDENTIAL",
              providerCredentialId: credentialId,
              credentialVersion: 1,
              credentialAuthorizationStatus: "REVOKED",
              repositoryId: repo.repositoryId,
              repositoryName: repo.fullName.split("/")[1],
              repositoryFullName: repo.fullName,
              defaultBranch: repo.defaultBranch,
              permissions: {
                source: SOURCE,
                synthetic: true,
                authorizationGranted: false,
              },
              status: "REVOKED",
              connectedAt: a.createdAt,
              revokedAt: stamp,
            },
          });
          await tx.repositorySnapshot.create({
            data: {
              id: snapshotId,
              assessmentId: a.id,
              connectionId,
              repositoryId: repo.repositoryId,
              repositoryFullName: repo.fullName,
              branch: repo.defaultBranch,
              commitSha: commit,
              providerMetadata: {
                source: SOURCE,
                synthetic: true,
                repositoryScanPerformed: false,
                referenceOnly: true,
              },
              actorId: a.ownerId,
              createdAt: a.createdAt,
            },
          });
          await tx.repositoryScanJob.create({
            data: {
              id: scanId,
              assessmentId: a.id,
              snapshotId,
              idempotencyKey: `${SOURCE}:scan:${a.id}`,
              triggerSource: "MANUAL",
              status: "BLOCKED",
              correlationId: SOURCE,
              blockedReason: "SYNTHETIC_REFERENCE_ONLY_NO_SCAN",
              createdAt: a.createdAt,
              updatedAt: stamp,
            },
          });
          await tx.assessmentCase.update({
            where: { assessmentId: a.id },
            data: {
              repositorySnapshotId: snapshotId,
              repositoryScanJobId: scanId,
              repositoryCommit: commit,
              pinnedAt: a.createdAt,
            },
          });
          const auditId = uuid("audit:" + a.id);
          await tx.assessmentCase.update({
            where: { assessmentId: a.id },
            data: { auditRequestRevision: 1 },
          });
          await tx.assessmentRuleAuditRequest.create({
            data: {
              requestId: auditId,
              assessmentId: a.id,
              requestRevision: 1,
              idempotencyKey: `${SOURCE}:audit:${a.id}`,
              requestDigest: createHash("sha256")
                .update(JSON.stringify(x.plan.selectedRuleIds))
                .digest("hex"),
              scopeMode: "SELECTED_RULES",
              status: "QUEUED",
              ruleSetVersionId: rs.id,
              ruleSetDigest: rs.ruleSetDigest,
              repositorySnapshotId: snapshotId,
              repositoryCommit: commit,
              requestedAt: a.createdAt,
            },
          });
          await tx.assessmentRuleAuditItem.createMany({
            data: x.decisions.map((d, i) => ({
              requestId: auditId,
              assessmentRuleId: d.assessmentRuleId,
              assessmentRuleVersion: d.assessmentRuleVersion,
              ordinal: i,
            })),
          });
          await tx.assessmentRuntime.update({
            where: { assessmentId: a.id },
            data: { currentAuditRequestId: auditId },
          });
          await tx.assessmentRuleAuditRequest.update({
            where: { requestId: auditId },
            data: { status: "RUNNING" },
          });
          await tx.assessment.update({
            where: { id: a.id },
            data: {
              lifecycleState: "ACTIVE",
              lifecycleRevision: { increment: 1 },
            },
          });
          await tx.assessmentRuleDecision.createMany({
            data: x.decisions.map((d) => ({ ...d, auditRequestId: auditId })),
          });
          for (const d of x.decisions) {
            await tx.assessmentDecisionCoverage.update({
              where: {
                assessmentId_assessmentRuleId: {
                  assessmentId: a.id,
                  assessmentRuleId: d.assessmentRuleId,
                },
              },
              data: { resolutionState: "INVESTIGATING", updatedAt: stamp },
            });
            await tx.assessmentDecisionCoverage.update({
              where: {
                assessmentId_assessmentRuleId: {
                  assessmentId: a.id,
                  assessmentRuleId: d.assessmentRuleId,
                },
              },
              data: {
                resolutionState: "RESOLVED",
                currentDecisionId: d.decisionId,
                decisionRevision: 1,
                updatedAt: stamp,
              },
            });
          }
          await tx.assessmentRuleAuditRequest.update({
            where: { requestId: auditId },
            data: { status: "COMPLETED", completedAt: stamp },
          });
          await tx.assessmentArtifact.create({
            data: {
              artifactId,
              assessmentId: a.id,
              kind: "FINAL_REPORT",
              lifecycleState: "BUILDING",
              ruleSetVersionId: rs.id,
              repositorySnapshotId: snapshotId,
              repositoryCommit: commit,
              caseRevision: 3,
              schemaVersion: x.report.schemaVersion,
              contentSha256: "sha256:" + x.stored.manifest.hash,
              sizeBytes: x.stored.sizeBytes,
              storageRef: JSON.stringify(x.stored.manifest),
              createdAt: stamp,
            },
          });
          await tx.assessmentArtifact.update({
            where: { artifactId },
            data: { lifecycleState: "ACTIVE", activatedAt: stamp },
          });
          await tx.assessment.update({
            where: { id: a.id },
            data: {
              lifecycleState: "FINALIZING",
              lifecycleRevision: { increment: 1 },
            },
          });
          await tx.assessment.update({
            where: { id: a.id },
            data: {
              lifecycleState: "COMPLETE",
              lifecycleRevision: { increment: 1 },
              updatedAt: stamp,
            },
          });
          await tx.assessmentRuntime.update({
            where: { assessmentId: a.id },
            data: { executionState: "SUCCEEDED", updatedAt: stamp },
          });
        }
      },
      { timeout: 120000 },
    );
    const loader = new AssessmentReportLoader(p, storage);
    for (const x of all)
      await loader.load({
        assessmentId: x.a.id,
        artifactId: x.artifactId,
        sessionUserId: x.a.ownerId,
        subjectRole: "CUSTOMER",
        correlationId: SOURCE,
      });
    manifest.completedScenarioArtifacts = all.map((x) => ({
      assessmentId: x.a.id,
      artifactId: x.artifactId,
      snapshotId: x.snapshotId,
      scanId: x.scanId,
      connectionId: x.connectionId,
      credentialId: x.credentialId,
      source: SOURCE,
    }));
    writeFileSync(`${DIR}/manifest.json`, JSON.stringify(manifest, null, 2));
    writeFileSync(
      `${DIR}/completed-report-verification.json`,
      JSON.stringify(
        {
          database: "lcsp_local",
          source: SOURCE,
          synthetic: true,
          completed: all.length,
          paused: scenario.plans.length - all.length,
          verifiedByProductionReportLoader: all.length,
          actualRepositoryScans: 0,
          actualProviderCalls: 0,
        },
        null,
        2,
      ),
    );
    console.log(
      JSON.stringify({ completed: all.length, reportsVerified: all.length }),
    );
  } finally {
    await p.$disconnect();
  }
}
await main();
