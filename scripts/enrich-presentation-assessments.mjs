// Keep local presentation manifests separate from the previously seeded production cohort.
const REPORT_DIR =
  process.env.LCSP_PRESENTATION_REPORT_DIR ?? "reports/presentation-activity";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import {
  assessmentEventSchema,
  humanResolutionRequestSchema,
} from "@lcsp/contracts/assessment";
export const SOURCE = "SYNTHETIC_PRESENTATION_2026";
const repos = JSON.parse(
  readFileSync(
    new URL("./data/presentation-repositories.json", import.meta.url),
    "utf8",
  ),
);
const uses = [
  "Chatbot giải đáp câu hỏi hỗ trợ khách hàng bằng văn bản; nhân viên tiếp nhận những trường hợp cần xử lý tài khoản.",
  "Công cụ hỗ trợ bộ phận nhân sự tổ chức bài trắc nghiệm; nhân viên nhân sự xem xét kết quả trước khi đưa ra quyết định tuyển dụng.",
  "Công cụ phân tích hồ sơ bồi thường để ưu tiên kiểm tra; chuyên viên phụ trách quyết định cuối cùng, không tự động từ chối hồ sơ.",
  "Công cụ hậu kỳ hình ảnh và video phục vụ sản xuất nội dung; chỉ tiếp nhận tư liệu do khách hàng cung cấp cho dự án.",
  "Công cụ xử lý và thay đổi khuôn mặt trong quy trình hậu kỳ; nhân viên kiểm tra sản phẩm trước khi bàn giao.",
  "Công cụ tạo giọng đọc phục vụ nội dung đào tạo; người phụ trách duyệt bản âm thanh trước khi phát hành.",
  "Thư viện đối chiếu khuôn mặt trong ứng dụng nội bộ; kết quả chỉ hỗ trợ xác minh, không tự động hạn chế quyền truy cập.",
  "Dịch vụ phân tích khuôn mặt cho nghiên cứu nội bộ; không dùng thuộc tính suy đoán để ra quyết định về cá nhân.",
  "SDK nhận diện khuôn mặt phục vụ đối chiếu danh tính nội bộ; không triển khai giám sát nơi công cộng.",
  "Nền tảng xây dựng trợ lý tra cứu tài liệu nội bộ; chỉ tra cứu bộ tài liệu được cấp quyền và không tự thực hiện giao dịch.",
];
/**
 * Business purpose: Build a reproducible repository-specific interview and bounded selection of existing rules.
 * Business rules:
 * - Repository identities come from the supplied sheet; statements are scenario assumptions, never repository scan findings.
 * - Selected rules are pending coverage only; no legal outcome or nonexistent repository commit is generated.
 * Execution flow:
 * 1. Hash the assessment identity into one of ten sources. 2. Rank existing rules deterministically. 3. Select a varied scope and three interview answers.
 * Failure cases:
 * - An empty rule catalog rejects rather than fabricating rule identifiers.
 * Side effects:
 * - Pure scenario projection; no execution, notifications or provider access.
 */
export function scenarioFor(assessment, rules) {
  if (!rules.length) throw Error("No existing rules");
  const seed = createHash("sha256").update(assessment.id).digest();
  const repoIndex = seed[0] % 10;
  const repo = repos[repoIndex];
  const sizes = [3, 5, 8, 12, 20, 35, 60];
  const count = Math.min(sizes[seed[1] % sizes.length], rules.length);
  const sorted = [...rules].sort((a, b) =>
    createHash("sha256")
      .update(assessment.id + a.assessmentRuleId)
      .digest("hex")
      .localeCompare(
        createHash("sha256")
          .update(assessment.id + b.assessmentRuleId)
          .digest("hex"),
      ),
  );
  const selected = sorted.slice(0, count);
  const sensitive = repoIndex >= 3 && repoIndex <= 8;
  const qa = [
    {
      question: `Đơn vị dự kiến sử dụng ${repo.fullName} cho mục đích nào và ai đưa ra quyết định cuối cùng?`,
      answer: uses[repoIndex],
      kind: "USE_CASE",
    },
    {
      question:
        "Những loại dữ liệu nào được tiếp nhận và ai được quyền truy cập?",
      answer: sensitive
        ? "Dữ liệu đầu vào gồm hình ảnh hoặc giọng nói do người tham gia cung cấp cho mục đích đã thông báo. Chỉ người xử lý được phân công và người quản lý dự án được truy cập."
        : "Dữ liệu gồm nội dung do người sử dụng nhập và tài liệu nghiệp vụ được cấp quyền. Nhân viên phụ trách chỉ được truy cập hồ sơ trong phạm vi công việc.",
      kind: "FACT",
    },
    {
      question:
        "Đơn vị dự kiến lưu giữ, xóa dữ liệu và tiếp nhận yêu cầu của người dùng như thế nào?",
      answer: `Dữ liệu làm việc được lưu tối đa ${[30, 60, 90][seed[2] % 3]} ngày sau khi kết thúc công việc. Người phụ trách tiếp nhận yêu cầu xem lại hoặc xóa dữ liệu; việc xóa và bàn giao được ghi nhận trong nhật ký nội bộ.`,
      kind: "FACT",
    },
  ];
  return { repo, repoIndex, selected, qa, source: SOURCE };
}
/**
 * Business purpose: Build runtime metadata that the canonical customer projection can read.
 * Business rules:
 * - Checkpoint namespace is the assessment identity, never the synthetic provenance label; no checkpoint or running lease is invented.
 * Execution flow:
 * 1. Copy assessment identity and timestamps. 2. Set a paused, unleased runtime with the supplied journal sequence.
 * Failure cases:
 * - Malformed identities remain rejectable by the shared runtime contract before persistence.
 * Side effects:
 * - Pure metadata construction; no execution or checkpoint persistence.
 */
export function buildScenarioRuntime(assessment, threadId, eventSequence) {
  return {
    assessmentId: assessment.id,
    threadId,
    rootAgentVersion: SOURCE,
    checkpointNamespace: assessment.id,
    checkpointId: null,
    currentExecutionId: null,
    executionState: "PAUSED",
    eventSequence,
    startedAt: assessment.createdAt,
    lastResumedAt: null,
    createdAt: assessment.createdAt,
    updatedAt: new Date(new Date(assessment.createdAt).getTime() + 7 * 60000),
  };
}

/**
 * Business purpose: Add traceable synthetic repository interviews to the existing presentation cohort without generating legal evidence.
 * Business rules:
 * - Only manifest-owned assessments may change; no real customer, financial receipt, credential or source rule is mutated.
 * - Repository references convey no credential authorization; all execution remains paused, no snapshots/checkpoints or legal decisions are invented.
 * Execution flow:
 * 1. Read cohort and active rules. 2. Build and validate event/question projections. 3. Atomically insert scenario history and pending coverage. 4. Save exact IDs in a manifest.
 * Failure cases:
 * - Existing runtime, invalid schema or persistence errors abort before partial enrichment; financial data is never rewritten.
 * Side effects:
 * - Inserts scenario metadata, interview declarations, paused runtime and published-history events; sends no queue message, email or model request.
 */
async function main() {
  process.loadEnvFile(".env");
  const manifest = JSON.parse(
    readFileSync(`${REPORT_DIR}/manifest.json`, "utf8"),
  );
  const { PrismaService } = await import("@lcsp/api/operations");
  const p = new PrismaService();
  const uuid = (key) => {
    const h = createHash("sha256").update(`${SOURCE}:${key}`).digest("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  try {
    const assessments = await p.assessment.findMany({
      where: { id: { in: manifest.ids.assessments } },
      orderBy: { id: "asc" },
    });
    const ruleSet = await p.complianceRuleSetVersion.findFirstOrThrow({
      where: { lifecycleState: "ACTIVE" },
      include: { assessmentRules: true },
    });
    const runtime = [],
      connections = [],
      facts = [],
      requests = [],
      events = [],
      outbox = [],
      coverage = [],
      plans = [];
    for (const a of assessments) {
      const s = scenarioFor(a, ruleSet.assessmentRules),
        threadId = uuid(`thread:${a.id}`),
        base = new Date(a.createdAt).getTime();
      let seq = 0;
      connections.push({
        id: uuid(`connection:${a.id}`),
        assessmentId: a.id,
        userId: a.ownerId,
        provider: s.repo.platform === "GitLab" ? "GITLAB" : "GITHUB",
        authenticationMode:
          s.repo.platform === "GitLab"
            ? "GITLAB_CLI_CREDENTIAL"
            : "GITHUB_CLI_CREDENTIAL",
        repositoryId: s.repo.repositoryId ?? s.repo.fullName,
        repositoryName: s.repo.fullName.split("/")[1],
        repositoryFullName: s.repo.fullName,
        defaultBranch: s.repo.defaultBranch ?? "main",
        permissions: {
          source: SOURCE,
          synthetic: true,
          repositoryUrl: s.repo.url,
          sourceSheet: s.repo.sourceUrl,
          credentialAuthorizationVerified: false,
          defaultBranchVerified: !!s.repo.defaultBranch,
        },
        status: "ACTIVE",
        connectedAt: a.createdAt,
      });
      for (const r of s.selected)
        coverage.push({
          assessmentId: a.id,
          assessmentRuleId: r.assessmentRuleId,
          ruleSetVersionId: ruleSet.id,
          assessmentRuleVersion: r.assessmentRuleVersion,
          resolutionState: "PENDING",
          updatedAt: a.createdAt,
        });
      for (const [q, qa] of s.qa.entries()) {
        const requestId = uuid(`question:${a.id}:${q}`),
          factId = uuid(`fact:${a.id}:${q}`),
          questionAt = new Date(base + (q * 2 + 1) * 60000),
          answeredAt = new Date(base + (q * 2 + 2) * 60000),
          r = s.selected[q % s.selected.length];
        const request = {
          requestId,
          assessmentId: a.id,
          threadId,
          status: "RESOLVED",
          caseRevision: q + 1,
          assessmentRuleId: r.assessmentRuleId,
          criterionIds: r.criteria.map((c) => c.criterionId),
          question: qa.question,
          unresolvedFact: qa.question,
          decisionImpact: [
            "Thông tin bối cảnh phục vụ việc xác định phạm vi kiểm tra; chưa phải kết luận tuân thủ.",
          ],
          resolutionAttempts: [
            "Cần thông tin nghiệp vụ từ người phụ trách để bổ sung bối cảnh.",
          ],
          controlType: "TEXT",
          choices: [],
          answers: [
            {
              doesNotKnow: false,
              answer: qa.answer,
              answeredAt: answeredAt.toISOString(),
            },
          ],
          resolvedFactId: factId,
          createdAt: questionAt,
          resolvedAt: answeredAt,
        };
        const { resolvedFactId, createdAt, resolvedAt, ...wire } = request;
        humanResolutionRequestSchema.parse({
          ...wire,
          createdAt: createdAt.toISOString(),
          resolvedAt: resolvedAt.toISOString(),
          resolvedFactRef: {
            type: "CONFIRMED_FACT",
            factId: resolvedFactId,
            caseRevision: q + 1,
          },
        });
        requests.push(request);
        facts.push({
          factId,
          assessmentId: a.id,
          caseRevision: q + 1,
          kind: qa.kind,
          authority: "HUMAN_PROVIDED",
          state: "ACCEPTED",
          statement: qa.answer,
          createdAt: answeredAt,
        });
        for (const [status, stamp] of [
          ["OPEN", questionAt],
          ["RESOLVED", answeredAt],
        ]) {
          const eventId = uuid(`event:${a.id}:${seq}`),
            outboxMessageId = uuid(`outbox:${eventId}`),
            payload = {
              requestId,
              fromStatus: status === "OPEN" ? null : "OPEN",
              toStatus: status,
              caseRevision: q + 1,
            };
          const event = {
            eventId,
            assessmentId: a.id,
            threadId,
            sequence: ++seq,
            timestamp: stamp,
            actorType: "API",
            eventType: "HUMAN_RESOLUTION_CHANGED",
            payload,
            outboxMessageId,
          };
          const { outboxMessageId: ignored, ...eventWire } = event;
          void ignored;
          assessmentEventSchema.parse({
            ...eventWire,
            timestamp: stamp.toISOString(),
          });
          events.push(event);
          outbox.push({
            id: outboxMessageId,
            aggregateType: "ASSESSMENT",
            aggregateId: a.id,
            eventType: "HUMAN_RESOLUTION_CHANGED",
            payload: { source: SOURCE, synthetic: true, eventId },
            status: "PUBLISHED",
            publishedAt: stamp,
            createdAt: stamp,
          });
        }
      }
      runtime.push(buildScenarioRuntime(a, threadId, seq));
      plans.push({
        assessmentId: a.id,
        repository: s.repo.fullName,
        repositoryUrl: s.repo.url,
        selectedRuleIds: s.selected.map((r) => r.assessmentRuleId),
        selectedRuleCount: s.selected.length,
        threadId,
        source: SOURCE,
      });
    }
    const output = {
      source: SOURCE,
      synthetic: true,
      sourceSheet: repos[0].sourceUrl,
      repositoryScansPerformed: false,
      legalOutcomesGenerated: false,
      assessmentCount: plans.length,
      questionAnswerPairs: requests.length,
      coverageCount: coverage.length,
      plans,
    };
    writeFileSync(
      `${REPORT_DIR}/assessment-scenarios.json`,
      JSON.stringify(output, null, 2),
    );
    if (!process.argv.includes("--apply")) {
      console.log(
        JSON.stringify({
          dryRun: true,
          assessments: plans.length,
          qaPairs: requests.length,
          pendingRules: coverage.length,
          repositories: new Set(plans.map((x) => x.repository)).size,
        }),
      );
      return;
    }
    await p.$transaction(
      async (tx) => {
        if (
          await tx.assessmentRuntime.count({
            where: { assessmentId: { in: manifest.ids.assessments } },
          })
        )
          throw Error("Cohort already has runtime; refusing overwrite");
        for (const plan of plans) {
          await tx.assessment.update({
            where: { id: plan.assessmentId },
            data: {
              name: `${plan.repository.split("/")[1]} — rà soát ${plan.selectedRuleCount} quy tắc`,
              description: `Phạm vi xem xét: ${plan.repositoryUrl}. Trao đổi với người phụ trách về mục đích sử dụng, quyền truy cập và lưu giữ dữ liệu.`,
              lifecycleState: "PAUSED",
              lifecycleRevision: 1,
            },
          });
          await tx.assessmentCase.update({
            where: { assessmentId: plan.assessmentId },
            data: {
              ruleSetVersionId: ruleSet.id,
              caseRevision: 0,
              auditMode: "CUSTOMER_SELECTED",
            },
          });
        }
        // Repository references are recorded in assessment descriptions and the scenario manifest; no credential authorization is fabricated.
        await tx.assessmentRuntime.createMany({ data: runtime });
        await tx.assessmentDecisionCoverage.createMany({ data: coverage }); // Facts must be accepted at the current case revision; advance the cohort one interview step at a time.
        for (const revision of [1, 2, 3]) {
          await tx.assessmentCase.updateMany({
            where: { assessmentId: { in: manifest.ids.assessments } },
            data: { caseRevision: revision },
          });
          await tx.assessmentCaseFact.createMany({
            data: facts.filter((f) => f.caseRevision === revision),
          });
        } // Preserve append-only answer history: requests start OPEN, then receive one answer under revision CAS.
        await tx.assessmentHumanRequest.createMany({
          data: requests.map((r) => ({
            ...r,
            status: "OPEN",
            answers: [],
            resolvedFactId: null,
            resolvedAt: null,
          })),
        });
        for (const r of requests) {
          await tx.assessmentHumanRequest.update({
            where: { requestId: r.requestId, requestRevision: 0 },
            data: {
              status: r.status,
              answers: r.answers,
              requestRevision: 1,
              resolvedFactId: r.resolvedFactId,
              resolvedAt: r.resolvedAt,
            },
          });
        }
        await tx.outboxMessage.createMany({ data: outbox });
        await tx.assessmentEvent.createMany({ data: events });
      },
      { timeout: 120000 },
    );
    manifest.assessmentEnrichment = {
      repositoryConnections: [],
      threads: runtime.map((x) => x.threadId),
      humanRequests: requests.map((x) => x.requestId),
      facts: facts.map((x) => x.factId),
      events: events.map((x) => x.eventId),
      outbox: outbox.map((x) => x.id),
    };
    writeFileSync(
      `${REPORT_DIR}/manifest.json`,
      JSON.stringify(manifest, null, 2),
    );
    console.log(
      JSON.stringify({
        applied: true,
        assessments: plans.length,
        qaPairs: requests.length,
        pendingRules: coverage.length,
      }),
    );
  } finally {
    await p.$disconnect();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
