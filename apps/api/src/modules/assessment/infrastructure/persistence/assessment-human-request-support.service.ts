import { createHash } from "node:crypto";
import {
  AUTHORED_LOCALIZATION_ENTITIES,
  assessmentHumanRequestViewSchema,
  type HumanRequestLegalCitation,
} from "@lcsp/contracts/assessment-domain";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { resolveResponseLanguage } from "@lcsp/contracts/shared/locale";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  Prisma,
  type AssessmentFactNeed,
  type AssessmentHumanRequest,
  type AssessmentHumanRequestDependency,
} from "@prisma/client";
import { humanRequestDependenciesOf } from "./assessment-human-request-dependencies.js";
import { factNeedViewOf } from "./assessment-fact-need.js";
import type { RbacRequestContext } from "../../../../platform/rbac/interfaces/rbac-request.interface.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

import { LocalePresentationProjectionService } from "../presentation/locale-presentation-projection.service.js";

/**
 * Business purpose: Extract a canonical Vietnamese statutory document number from a document identifier or title.
 * Business rules:
 * - Recognizes slash-separated (`91/2025/QH15`) and slug (`91-2025-QH15`, `142-2026-ND-CP`) formats.
 * - Returns null when unrecognized without fabricating statutory identifiers.
 * Execution flow:
 * 1. Check `documentId` and `title` against slash-separated statutory pattern.
 * 2. Fall back to hyphenated slug pattern and normalize `ND-CP`/`QD-TTG`.
 * Failure cases:
 * - Unrecognized or empty input returns null.
 * Side effects:
 * - None: pure string formatting.
 */
function formatStatutoryDocumentNumber(
  documentId: string,
  title: string | null | undefined,
): string | null {
  for (const candidate of [documentId, title ?? ""]) {
    const slash = candidate.match(/\b(\d+)\/(\d+)\/([A-ZĐa-zđ0-9-]+)\b/u);
    if (slash) {
      return `${slash[1]}/${slash[2]}/${slash[3].toUpperCase().replace("ND-CP", "NĐ-CP")}`;
    }
    const dash = candidate.match(/^(\d+)-(\d{4})-(QH\d+|ND-CP|QD-TTg|TT-[A-Z0-9-]+)$/iu);
    if (dash) {
      return `${dash[1]}/${dash[2]}/${dash[3].toUpperCase().replace("ND-CP", "NĐ-CP").replace("QD-TTG", "QĐ-TTg")}`;
    }
  }
  return null;
}

/** Owner-scoped persistence projection shared by human request reads and answers. */
@Injectable()
export class AssessmentHumanRequestSupport {
  constructor(
    private readonly projectionService: LocalePresentationProjectionService,
  ) {}

  /**
   * Asserts owner access and optionally locks the assessment and runtime records.
   *
   * Business purpose:
   * Guarantees tenant isolation and prevents race conditions for customer-directed human clarification requests.
   *
   * Business rules:
   * - Actor must have customer role and match the assessment ownerId.
   * - Pessimistic row locking is scoped to both assessmentId and actor userId to prevent cross-tenant lock DoS.
   *
   * Execution flow:
   * 1. If lock is true, acquire pessimistic lock on Assessment row scoped to actor userId.
   * 2. Fetch assessment including runtime.
   * 3. Verify actor role is customer and userId matches assessment ownerId.
   * 4. If lock is true, acquire pessimistic lock on AssessmentRuntime row.
   * 5. Return loaded assessment entity.
   *
   * Failure cases:
   * - Assessment not found, role not customer, or userId mismatch: throws NOT_FOUND with ASSESSMENT_NOT_FOUND.
   *
   * Side effects:
   * - Acquires exclusive row locks on Assessment and AssessmentRuntime tables when lock flag is true.
   */
  async requireOwner(
    tx: Prisma.TransactionClient,
    input: {
      assessmentId: string;
      actor: RbacRequestContext;
      correlationId: string;
    },
    lock = false,
  ) {
    if (lock)
      // Scoped row lock with ownerId prevents Cross-Tenant Row-Lock DoS (BOLA).
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "Assessment" WHERE "id" = ${input.assessmentId} AND "ownerId" = ${input.actor.userId} FOR UPDATE`,
      );
    const assessment = await tx.assessment.findUnique({
      where: { id: input.assessmentId },
      include: { runtime: true },
    });
    if (
      !assessment ||
      input.actor.role !== AUTH_USER_ROLES.customer ||
      assessment.ownerId !== input.actor.userId
    ) {
      throw problemException(
        ASSESSMENT_ERROR_CODES.notFound,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    if (lock)
      await tx.$queryRaw(
        Prisma.sql`SELECT 1 FROM "AssessmentRuntime" WHERE "assessmentId" = ${input.assessmentId} FOR UPDATE`,
      );
    return assessment;
  }

  /**
   * Business purpose: Load pinned verbatim legal citations for an assessment's own rule-set version.
   * Business rules:
   * - Scoped strictly to `ruleSetVersionId` from the owner's authorized `Assessment` record (BOLA-safe).
   * - Returns only official legal provenance (`LegalDocumentChunk` + `LegalSourceDocument`), never
   *   engineering rule prompts or internal assessment criteria.
   * Execution flow:
   * 1. Return an empty map immediately if `ruleSetVersionId` or `ruleIds` is empty.
   * 2. Query `AssessmentRule` -> `LegalRequirement` -> `LegalRequirementProvenance` -> `LegalDocumentChunk` / `LegalSourceDocument`.
   * 3. Deduplicate citations per rule by `(documentId, locator)`.
   * Failure cases:
   * - Missing provenance rows produce an empty array for that rule without fabricating citations.
   * Side effects:
   * - Read-only database query inside the caller's transaction.
   */
  async loadLegalCitationsByRuleId(
    tx: Prisma.TransactionClient,
    ruleSetVersionId: string | null | undefined,
    ruleIds: readonly string[],
  ): Promise<Map<string, HumanRequestLegalCitation[]>> {
    const byRule = new Map<string, HumanRequestLegalCitation[]>();
    if (!ruleSetVersionId || ruleIds.length === 0) return byRule;

    const rules = await tx.assessmentRule.findMany({
      where: {
        ruleSetVersionId,
        assessmentRuleId: { in: [...new Set(ruleIds)] },
      },
      select: {
        assessmentRuleId: true,
        legalRequirementLinks: {
          select: {
            legalRequirement: {
              select: {
                legalRequirementId: true,
                title: true,
                provenance: {
                  orderBy: { ordinal: "asc" },
                  select: {
                    legalSourceVersionId: true,
                    documentId: true,
                    locator: true,
                    contentSha256: true,
                    chunk: {
                      select: {
                        legalSourceVersionId: true,
                        documentId: true,
                        locator: true,
                        content: true,
                        contentSha256: true,
                        sourceDocument: {
                          select: {
                            id: true,
                            title: true,
                            sourceUrl: true,
                            sourceSha256: true,
                            sourceEffectStatus: true,
                            effectiveDate: true,
                            originalFileName: true,
                            blobSha256: true,
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    for (const rule of rules) {
      const byKey = new Map<string, HumanRequestLegalCitation>();
      for (const link of rule.legalRequirementLinks) {
        const req = link.legalRequirement;
        for (const prov of req.provenance) {
          const dedupKey = `${prov.legalSourceVersionId}::${prov.documentId}::${prov.locator}::${prov.contentSha256}`;
          const existing = byKey.get(dedupKey);
          if (existing) {
            if (req.title && !existing.legalRequirementTitles.includes(req.title)) {
              existing.legalRequirementTitles.push(req.title);
            }
            continue;
          }
          const chunk = prov.chunk;
          const computedSha = createHash("sha256")
            .update(chunk.content, "utf8")
            .digest("hex");
          // Fail closed: provenance is verified only when chunk content, stored chunk digest,
          // provenance digest, version ID, documentId, and locator all match.
          const provenanceVerified =
            computedSha === prov.contentSha256 &&
            (!chunk.contentSha256 || chunk.contentSha256 === prov.contentSha256) &&
            (!chunk.legalSourceVersionId ||
              chunk.legalSourceVersionId === prov.legalSourceVersionId) &&
            (!chunk.documentId || chunk.documentId === prov.documentId) &&
            (!chunk.locator || chunk.locator === prov.locator);

          const srcDoc = chunk.sourceDocument;
          byKey.set(dedupKey, {
            documentId: prov.documentId,
            documentTitle: srcDoc.title || prov.documentId,
            documentNumber: formatStatutoryDocumentNumber(
              prov.documentId,
              srcDoc.title,
            ),
            documentRowId: srcDoc.id,
            legalSourceVersionId: prov.legalSourceVersionId,
            locator: prov.locator,
            sourceUrl: srcDoc.sourceUrl ?? null,
            effectiveStatus: srcDoc.sourceEffectStatus ?? null,
            effectiveDate: srcDoc.effectiveDate
              ? srcDoc.effectiveDate.toISOString().slice(0, 10)
              : null,
            hasOriginal: Boolean(srcDoc.blobSha256 || srcDoc.originalFileName),
            rawContent: provenanceVerified ? chunk.content : null,
            contentSha256: prov.contentSha256,
            sourceSha256: srcDoc.sourceSha256 ?? null,
            provenanceVerified,
            assessmentRuleId: rule.assessmentRuleId,
            criterionIds: [],
            legalRequirementId: req.legalRequirementId,
            legalRequirementTitle: req.title,
            legalRequirementTitles: req.title ? [req.title] : [],
          });
        }
      }
      byRule.set(rule.assessmentRuleId, [...byKey.values()]);
    }
    return byRule;
  }

  /**
   * Business purpose: Present one factual question and all its rule dependencies in the reader's locale.
   * Business rules:
   * - Localized text never changes canonical request, answer, rule or choice identities.
   * Execution flow:
   * 1. Resolve presentation projections for customer-facing text.
   * 2. Validate the projected view including normalized dependency identities and pinned legal citations.
   * Failure cases:
   * - Invalid persisted request values fail contract parsing; unavailable translations retain canonical text.
   * Side effects:
   * - Read-only projection and translation-cache access; no assessment records are mutated.
   */
  async view(
    row: AssessmentHumanRequest & {
      dependencies?: AssessmentHumanRequestDependency[];
      factNeed?: AssessmentFactNeed | null;
    },
    targetLocale?: string | null,
    legalCitations: HumanRequestLegalCitation[] = [],
  ) {
    const locale = targetLocale ? resolveResponseLanguage(targetLocale) : null;
    let question = row.question;
    let unresolvedFact = row.unresolvedFact;
    let decisionImpact = row.decisionImpact;
    let resolutionAttempts = row.resolutionAttempts;
    let choices = row.choices;

    if (locale) {
      const projected = await this.projectionService.projectDocument(
        {
          question: row.question,
          unresolvedFact: row.unresolvedFact,
          ...(Array.isArray(row.decisionImpact)
            ? { decisionImpact: row.decisionImpact as string[] }
            : {}),
          ...(Array.isArray(row.resolutionAttempts)
            ? { resolutionAttempts: row.resolutionAttempts as string[] }
            : {}),
          ...(Array.isArray(row.choices)
            ? {
                choices: (
                  row.choices as Array<{ value: string; label: string }>
                ).map((choice) => ({ label: choice.label })),
              }
            : {}),
        },
        locale,
        row.assessmentId,
        {
          entityType: AUTHORED_LOCALIZATION_ENTITIES.HUMAN_REQUEST,
          entityId: row.requestId,
          canonicalRevision: String(row.requestRevision),
        },
      );

      question = projected.question;
      unresolvedFact = projected.unresolvedFact;
      if (Array.isArray(row.decisionImpact) && projected.decisionImpact) {
        decisionImpact = projected.decisionImpact;
      }
      if (
        Array.isArray(row.resolutionAttempts) &&
        projected.resolutionAttempts
      ) {
        resolutionAttempts = projected.resolutionAttempts;
      }
      if (Array.isArray(row.choices) && projected.choices) {
        const projectedChoices = projected.choices;
        choices = (row.choices as Array<{ value: string; label: string }>).map(
          (choice, index) => ({
            value: choice.value,
            label: projectedChoices[index]?.label ?? choice.label,
          }),
        );
      }
    }

    return assessmentHumanRequestViewSchema.parse({
      requestId: row.requestId,
      requestRevision: row.requestRevision,
      openedCaseRevision: row.caseRevision,
      status: row.status,
      assessmentRuleId: row.assessmentRuleId,
      criterionIds: row.criterionIds,
      dependencies: humanRequestDependenciesOf(row),
      question,
      unresolvedFact,
      decisionImpact,
      resolutionAttempts,
      controlType: row.controlType,
      choices,
      checkpointId: row.checkpointId,
      resolvedFactId: row.resolvedFactId,
      answers: row.answers,
      ...(row.factNeed ? { factNeed: factNeedViewOf(row.factNeed) } : {}),
      legalCitations,
    });
  }
}
