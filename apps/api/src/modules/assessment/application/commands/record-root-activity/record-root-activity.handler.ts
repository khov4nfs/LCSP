import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
} from "@lcsp/contracts/assessment";
import { ASSESSMENT_DOMAIN_ERROR_CODES } from "@lcsp/contracts/assessment-domain";
import { HttpStatus } from "@nestjs/common";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { problemException } from "../../../../../platform/http/filters/error.factory.js";
import { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { AssessmentRuntimeAuthority } from "../../services/assessment-runtime-authority.service.js";
import {
  AssessmentCaseSupport,
  ROOT_AUDIT_ACTOR,
} from "../../../infrastructure/persistence/assessment-case-support.service.js";
import {
  RecordRootActivityCommand,
  type RecordRootActivityResult,
} from "./record-root-activity.command.js";

// A researcher chain is never longer than the researchers one assessment may hold.
const MAX_RESEARCHER_DEPTH = 20;

@CommandHandler(RecordRootActivityCommand)
export class RecordRootActivityHandler implements ICommandHandler<RecordRootActivityCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authority: AssessmentRuntimeAuthority,
    private readonly support: AssessmentCaseSupport,
    private readonly events: AssessmentEventAppender,
  ) {}

  /**
   * Business purpose: Record what the leased Root and its researcher tree are doing.
   *
   * Business rules:
   * - Only the holder of the Root lease may report; Root events carry its own execution.
   * - A researcher event needs a task identity and a parent that is the leased Root or one of its recorded researchers.
   *
   * Execution flow:
   * 1. Authorize the runtime lease. 2. Check the execution lineage. 3. Append the activity event.
   *
   * Failure cases:
   * - Missing, foreign or unrooted lineage is rejected with EXECUTION_LEASE_INVALID and nothing is written.
   *
   * Side effects:
   * - Appends one audited assessment event and its outbox message in the same transaction.
   */
  async execute(
    input: RecordRootActivityCommand,
  ): Promise<RecordRootActivityResult> {
    const request = input.request;
    return this.prisma.$transaction(async (tx) => {
      const run = await this.authority.authorizeInTx(tx, {
        ...input,
        requireActive: false,
      });
      const isChild =
        request.actorType === ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT;
      const authorized = isChild
        ? Boolean(request.taskId) &&
          (await this.descendsFromRun(
            tx,
            input.assessmentId,
            request.parentExecutionId,
            run.executionId,
          ))
        : request.executionId === run.executionId;
      if (!authorized) {
        throw problemException(
          ASSESSMENT_DOMAIN_ERROR_CODES.EXECUTION_LEASE_INVALID,
          input.correlationId,
          { status: HttpStatus.FORBIDDEN },
        );
      }
      const event = await this.events.appendInTx(tx, {
        assessmentId: input.assessmentId,
        correlationId: input.correlationId,
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED,
        actorType: request.actorType,
        executionId: request.executionId,
        ...(isChild
          ? {
              parentExecutionId: request.parentExecutionId,
              taskId: request.taskId,
            }
          : {}),
        payload: { kind: request.kind, labelKey: request.labelKey },
        auditActor: ROOT_AUDIT_ACTOR,
      });
      return { eventId: event.eventId, sequence: event.sequence };
    });
  }

  /**
   * Business purpose: Prove that a reported parent belongs to the tree of the leased Root.
   *
   * Business rules:
   * - Only researcher events already recorded for this assessment extend the chain.
   *
   * Execution flow:
   * 1. Walk from the claimed parent through recorded parents until the Root execution is reached.
   *
   * Failure cases:
   * - An unknown parent, a broken chain or an over-long chain is not a descendant.
   *
   * Side effects:
   * - Read-only queries inside the caller's transaction.
   */
  private async descendsFromRun(
    tx: Prisma.TransactionClient,
    assessmentId: string,
    parentExecutionId: string | undefined,
    rootExecutionId: string | null,
  ): Promise<boolean> {
    let executionId = parentExecutionId;
    for (let depth = 0; executionId && depth < MAX_RESEARCHER_DEPTH; depth++) {
      if (executionId === rootExecutionId) return true;
      const recorded = await tx.assessmentEvent.findFirst({
        where: {
          assessmentId,
          executionId,
          actorType: ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT,
        },
        select: { parentExecutionId: true },
      });
      executionId = recorded?.parentExecutionId ?? undefined;
    }
    return false;
  }
}
