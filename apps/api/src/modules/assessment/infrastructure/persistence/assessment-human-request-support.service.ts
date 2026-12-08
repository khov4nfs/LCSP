import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import {
  CITATION_ROLES,
  assessmentHumanRequestViewSchema,
  type HumanRequestLegalCitation,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { HttpStatus, Injectable } from "@nestjs/common";
import {
  Prisma,
  type AssessmentFactNeed,
  type AssessmentHumanRequest,
  type AssessmentHumanRequestDependency,
} from "@prisma/client";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import type { RbacRequestContext } from "../../../../platform/rbac/interfaces/rbac-request.interface.js";
import { factNeedViewOf } from "./assessment-fact-need.js";
import { humanRequestDependenciesOf } from "./assessment-human-request-dependencies.js";

import {
  ancestorLocatorsOf,
  verifyAndProjectPinnedChunk,
} from "./pinned-legal-citation.helper.js";

/** Owner-scoped persistence projection shared by human request reads and answers. */
@Injectable()
export class AssessmentHumanRequestSupport {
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
   * 2. Fetch only the actor-owned assessment including runtime.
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
    // Why: An id-only lookup hydrates a foreign customer's runtime before the owner check.
    // How: Push the owner predicate into the database lookup while keeping the same 404 masking.
    // Invariant: No foreign assessment or runtime row is materialized for this request.
    const assessment = await tx.assessment.findFirst({
      where: { id: input.assessmentId, ownerId: input.actor.userId },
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
   *   internal rule prompts or internal assessment criteria.
   * Execution flow:
   * 1. Return an empty map immediately if `ruleSetVersionId` or `ruleIds` is empty.
   * 2. Query `AssessmentRule` -> `LegalRequirement` -> `LegalRequirementProvenance` -> `LegalDocumentChunk` (with `hierarchy`) / `LegalSourceDocument`.
   * 3. Batch-load exact ancestor `LegalDocumentChunk` rows (`Điều`, `Khoản`) for multi-segment locators scoped to each citation's `(legalSourceVersionId, documentId)`.
   * 4. Verify provenance fail-closed and deduplicate citations per rule by `(documentId, locator)`.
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
                        hierarchy: true,
                        sourceDocument: {
                          select: {
                            id: true,
                            legalSourceVersionId: true,
                            documentId: true,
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

    // Why: Citations pointing at nested clauses or points (e.g. art-20::cl-6::pt-a) need parent Điều and Khoản text
    // so customers see full statutory context rather than an isolated point fragment.
    // How: Batch-collect ancestor locators per (legalSourceVersionId, documentId) and load exact matching LegalDocumentChunk rows in one query.
    // Invariant: Queries remain scoped strictly to each provenance row's pinned (legalSourceVersionId, documentId) pair, never cross-version.
    const ancestorKeysByDoc = new Map<
      string,
      {
        legalSourceVersionId: string;
        documentId: string;
        locators: Set<string>;
      }
    >();
    for (const rule of rules) {
      for (const link of rule.legalRequirementLinks) {
        for (const prov of link.legalRequirement.provenance) {
          const ancestors = ancestorLocatorsOf(prov.locator);
          if (ancestors.length === 0) continue;
          const docKey = `${prov.legalSourceVersionId}::${prov.documentId}`;
          let entry = ancestorKeysByDoc.get(docKey);
          if (!entry) {
            entry = {
              legalSourceVersionId: prov.legalSourceVersionId,
              documentId: prov.documentId,
              locators: new Set<string>(),
            };
            ancestorKeysByDoc.set(docKey, entry);
          }
          for (const ancestor of ancestors) {
            entry.locators.add(ancestor);
          }
        }
      }
    }

    const ancestorContentByDoc = new Map<string, Map<string, string>>();
    const legalChunkModel = (
      tx as unknown as {
        legalDocumentChunk?: {
          findMany: (args: unknown) => Promise<
            Array<{
              legalSourceVersionId: string;
              documentId: string;
              locator: string;
              content: string;
            }>
          >;
        };
      }
    ).legalDocumentChunk;

    if (
      ancestorKeysByDoc.size > 0 &&
      typeof legalChunkModel?.findMany === "function"
    ) {
      const ancestorRows = await legalChunkModel.findMany({
        where: {
          OR: [...ancestorKeysByDoc.values()].map((entry) => ({
            legalSourceVersionId: entry.legalSourceVersionId,
            documentId: entry.documentId,
            locator: { in: [...entry.locators] },
          })),
        },
        select: {
          legalSourceVersionId: true,
          documentId: true,
          locator: true,
          content: true,
        },
      });
      for (const row of ancestorRows) {
        const docKey = `${row.legalSourceVersionId}::${row.documentId}`;
        let byLocator = ancestorContentByDoc.get(docKey);
        if (!byLocator) {
          byLocator = new Map<string, string>();
          ancestorContentByDoc.set(docKey, byLocator);
        }
        byLocator.set(row.locator, row.content);
      }
    }

    for (const rule of rules) {
      const byKey = new Map<string, HumanRequestLegalCitation>();
      for (const link of rule.legalRequirementLinks) {
        const req = link.legalRequirement;
        for (const prov of req.provenance) {
          const dedupKey = `${prov.legalSourceVersionId}::${prov.documentId}::${prov.locator}::${prov.contentSha256}`;
          const existing = byKey.get(dedupKey);
          if (existing) {
            if (
              req.title &&
              !existing.legalRequirementTitles.includes(req.title)
            ) {
              existing.legalRequirementTitles.push(req.title);
            }
            existing.bindings.push({
              assessmentRuleId: rule.assessmentRuleId,
              legalRequirementId: req.legalRequirementId,
              legalRequirementTitle: req.title ?? null,
              criterionIds: [],
              citationRole: CITATION_ROLES.PRIMARY_FACT_BASIS,
            });
            continue;
          }
          const docKey = `${prov.legalSourceVersionId}::${prov.documentId}`;
          const verified = verifyAndProjectPinnedChunk(
            prov,
            ancestorContentByDoc.get(docKey),
          );
          byKey.set(dedupKey, {
            ...verified,
            citationRole: CITATION_ROLES.PRIMARY_FACT_BASIS,
            assessmentRuleId: rule.assessmentRuleId,
            criterionIds: [],
            legalRequirementId: req.legalRequirementId,
            legalRequirementTitle: req.title,
            legalRequirementTitles: req.title ? [req.title] : [],
            bindings: [
              {
                assessmentRuleId: rule.assessmentRuleId,
                legalRequirementId: req.legalRequirementId,
                legalRequirementTitle: req.title ?? null,
                criterionIds: [],
                citationRole: CITATION_ROLES.PRIMARY_FACT_BASIS,
              },
            ],
          });
        }
      }
      byRule.set(rule.assessmentRuleId, [...byKey.values()]);
    }
    return byRule;
  }

  /**
   * Business purpose: Present the persisted factual question and all its rule dependencies.
   * Business rules:
   * - Use the persisted request, rule and choice identities.
   * Execution flow:
   * 1. Read the question and its choice labels from the stored request.
   * 2. Validate the projected view including normalized dependency identities and pinned legal citations.
   * Failure cases:
   * - Invalid persisted request values fail contract parsing.
   * Side effects:
   * - Read-only projection; no assessment records are mutated.
   */
  view(
    row: AssessmentHumanRequest & {
      dependencies?: AssessmentHumanRequestDependency[];
      factNeed?: AssessmentFactNeed | null;
    },
    legalCitations: HumanRequestLegalCitation[] = [],
  ) {
    return Promise.resolve(
      assessmentHumanRequestViewSchema.parse({
        requestId: row.requestId,
        requestRevision: row.requestRevision,
        openedCaseRevision: row.caseRevision,
        status: row.status,
        assessmentRuleId: row.assessmentRuleId,
        criterionIds: row.criterionIds,
        dependencies: humanRequestDependenciesOf(row),
        question: row.question,
        unresolvedFact: row.unresolvedFact,
        decisionImpact: row.decisionImpact,
        resolutionAttempts: row.resolutionAttempts,
        controlType: row.controlType,
        choices: row.choices,
        checkpointId: row.checkpointId,
        resolvedFactId: row.resolvedFactId,
        answers: row.answers,
        ...(row.factNeed ? { factNeed: factNeedViewOf(row.factNeed) } : {}),
        legalCitations,
      }),
    );
  }
}
