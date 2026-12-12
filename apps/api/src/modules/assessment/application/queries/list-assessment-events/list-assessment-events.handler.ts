import { HttpStatus } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { ASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment";
import { assessmentEventsPageSchema } from "@lcsp/contracts/assessment-domain";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import {
  CANONICAL_EVENT_SELECT,
  toAssessmentEvent,
} from "../../../../../platform/runtime-events/canonical-assessment-event.mapper.js";
import { ListAssessmentEventsQuery } from "./list-assessment-events.query.js";
import { redactAssessmentPublicValue } from "../../../../../platform/text/assessment-public-redaction.js";

@QueryHandler(ListAssessmentEventsQuery)
export class ListAssessmentEventsHandler implements IQueryHandler<ListAssessmentEventsQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Return the owner's ordered event history with its persisted payloads.
   * Business rules:
   * - Only the owning customer can read the canonical history.
   * - Project supported sensitive values out of event payloads while keeping persisted sequence and identities.
   * Execution flow:
   * 1. Authorize the owner, read one canonical page and map events in sequence order.
   * Failure cases:
   * - Foreign assessments return not-found.
   * Side effects:
   * - Read persisted events without mutating assessment state.
   */
  async execute(input: ListAssessmentEventsQuery) {
    // Scope the existence check to the owner before looking up any event rows.
    const assessment =
      input.subjectRole === AUTH_USER_ROLES.customer
        ? await this.prisma.assessment.findFirst({
            where: { id: input.assessmentId, ownerId: input.sessionUserId },
            select: { id: true },
          })
        : null;
    if (!assessment) {
      throw problemException(
        ASSESSMENT_ERROR_CODES.notFound,
        input.correlationId,
        { status: HttpStatus.NOT_FOUND },
      );
    }
    const { afterSequence, limit } = input.page;
    const rows = await this.prisma.assessmentEvent.findMany({
      where: {
        assessmentId: input.assessmentId,
        sequence: { gt: afterSequence },
      },
      orderBy: { sequence: "asc" },
      take: limit + 1,
      select: CANONICAL_EVENT_SELECT,
    });
    // Validate and redact the public copy without rewriting immutable event history.
    const events = rows.slice(0, limit).map((row) =>
      toAssessmentEvent({
        ...row,
        payload: redactAssessmentPublicValue(row.payload),
      }),
    );
    return assessmentEventsPageSchema.parse({
      assessmentId: input.assessmentId,
      events,
      hasMore: rows.length > limit,
      nextAfterSequence: events.at(-1)?.sequence ?? null,
    });
  }
}
