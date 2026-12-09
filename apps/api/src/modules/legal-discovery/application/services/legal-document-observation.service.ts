import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import { AUDIT_DECISIONS, AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
  type LegalDiscoveryAlertReason,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";

import { toPrismaLegalSourceLifecycleStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { classifyEffectStatus } from "../../domain/effect-state.js";
import {
  toPrismaAlertReason,
  toPrismaSource,
} from "../../infrastructure/discovery-status.mapper.js";

type PendingAlert = {
  reason: LegalDiscoveryAlertReason;
  fingerprint: string;
  detail: Record<string, string>;
};

/**
 * Business purpose: Give an alert an identity per document, reason and observed state, so the same change is
 * announced once however often the worker re-observes it.
 *
 * Business rules:
 * - The fingerprint depends only on the reason and the observed state (effect status or content hash).
 *
 * Execution flow:
 * 1. Hash `<reason>|<state>` with SHA-256.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function fingerprintOf(
  reason: LegalDiscoveryAlertReason,
  state: string,
): string {
  return createHash("sha256").update(`${reason}|${state}`).digest("hex");
}

/** Compares what the official source says today with what the library holds and raises informational alerts. */
@Injectable()
export class LegalDocumentObservationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
  ) {}

  /**
   * Business purpose: Tell administrators when a law already in the library changed legal effect or text at its
   * official source, without changing the library document itself.
   *
   * Business rules:
   * - Only documents of the ACTIVE library version are watched; an unknown document is ignored.
   * - A different legal effect from the one the library stored raises an alert at once, even on the first
   *   observation. The source's wording and the library's own statuses are mapped onto one set of effect
   *   states first; when the library never stated its effect (NOT_STATED, UNKNOWN) or the source's status is
   *   not recognised, nothing is compared and no alert is raised.
   * - A content fingerprint different from the previous observation raises an alert; the first fingerprint is
   *   only a baseline, because the library stores a hash of another representation of the text.
   * - The same change raises one alert: alerts are unique per document and observed state.
   * - Alerts are informational; nothing in the library, rule sets or assessments changes.
   *
   * Execution flow:
   * 1. In one transaction find the document in the ACTIVE version and the previous observation.
   * 2. Work out which alerts the observation warrants and store the new observation.
   * 3. Insert the alerts, skipping ones that already exist, and audit each new alert.
   *
   * Failure cases:
   * - Database or audit failures roll back the observation and alerts together, so the worker's next run
   *   observes again.
   *
   * Side effects:
   * - Upserts the observation, inserts alerts and writes one audit event per new alert (actor `legal-discovery`).
   */
  async record(input: {
    documentId: string;
    source: LegalDiscoverySource;
    effectStatus: string;
    contentSha256: string;
    correlationId: string;
  }): Promise<{ alertCreated: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const document = await tx.legalSourceDocument.findFirst({
        where: {
          documentId: input.documentId,
          legalSourceVersion: {
            status: toPrismaLegalSourceLifecycleStatus(
              LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
            ),
          },
        },
        select: { sourceEffectStatus: true },
      });
      if (!document) return { alertCreated: false };
      const previous = await tx.legalDocumentObservation.findUnique({
        where: { documentId: input.documentId },
      });

      const pending: PendingAlert[] = [];
      const libraryState = classifyEffectStatus(document.sourceEffectStatus);
      const observedState = classifyEffectStatus(input.effectStatus);
      // An unstated or unrecognised effect on either side cannot be compared, so it is never a change.
      if (libraryState && observedState && libraryState !== observedState) {
        pending.push({
          reason: LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
          fingerprint: fingerprintOf(
            LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
            observedState,
          ),
          detail: { libraryState, observedState },
        });
      }
      if (previous && previous.contentSha256 !== input.contentSha256) {
        pending.push({
          reason: LEGAL_DISCOVERY_ALERT_REASONS.contentChanged,
          fingerprint: fingerprintOf(
            LEGAL_DISCOVERY_ALERT_REASONS.contentChanged,
            input.contentSha256,
          ),
          detail: {
            previousSha256: previous.contentSha256,
            observedSha256: input.contentSha256,
          },
        });
      }

      const observed = {
        source: toPrismaSource(input.source),
        effectStatus: input.effectStatus,
        contentSha256: input.contentSha256,
        observedAt: new Date(),
      };
      await tx.legalDocumentObservation.upsert({
        where: { documentId: input.documentId },
        create: { documentId: input.documentId, ...observed },
        update: observed,
      });

      let created = 0;
      for (const alert of pending) {
        const inserted = await tx.legalDocumentUpdateAlert.createMany({
          data: [
            {
              documentId: input.documentId,
              fingerprint: alert.fingerprint,
              reason: toPrismaAlertReason(alert.reason),
              detail: alert.detail,
            },
          ],
          skipDuplicates: true,
        });
        if (inserted.count === 0) continue;
        created += 1;
        await this.audit.writeInTx(
          {
            eventType: AUDIT_EVENT_TYPES.legalDiscoveryAlertRaised,
            actorId: LEGAL_DISCOVERY_SYSTEM_ACTOR,
            resourceId: input.documentId,
            decision: AUDIT_DECISIONS.allow,
            correlationId: input.correlationId,
            payload: { reason: alert.reason, source: input.source },
          },
          tx,
        );
      }
      return { alertCreated: created > 0 };
    });
  }
}
