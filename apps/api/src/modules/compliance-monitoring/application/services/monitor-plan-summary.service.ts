import { Injectable } from "@nestjs/common";
import type { ReassessmentPreviewResponse } from "@lcsp/contracts/assessment-domain";
import type { CompliancePlanSummary } from "@lcsp/contracts/compliance-monitoring";

import { LegalSourceDocumentService } from "../../../legal-source/application/services/legal-source-document.service.js";
import { summarizePlan } from "../../domain/plan-summary.js";

@Injectable()
export class MonitorPlanSummaryService {
  constructor(private readonly documents: LegalSourceDocumentService) {}

  /**
   * Business purpose: Show which published provisions affected the monitoring plan using the plan's pinned legal source.
   * Business rules:
   * - Resolve changed document identities only within the source version referenced by the preview.
   * Execution flow:
   * 1. Collect the unique documents in the legal changes.
   * 2. Read their metadata and attach it to the advisory summary.
   * Failure cases:
   * - A missing document (for example, a removal) keeps its stored reference without an invented date.
   * Side effects:
   * - Reads document metadata only. The plan is unchanged.
   */
  async summarize(
    response: ReassessmentPreviewResponse,
    estimatedCredits: number | null,
  ): Promise<CompliancePlanSummary> {
    const documentIds = [
      ...new Set(
        response.plan.legalImpact?.changes.map(({ documentId }) => documentId),
      ),
    ];
    const legalDocuments =
      documentIds.length > 0
        ? await this.documents.readDocumentFacts(
            response.plan.legalSourceVersionId,
            documentIds,
          )
        : undefined;
    return summarizePlan({ response, estimatedCredits, legalDocuments });
  }
}
