import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  approveChangeEventResponseSchema,
  type ApproveChangeEventResponse,
  type ComplianceChangeEventState,
} from "@lcsp/contracts/compliance-monitoring";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import { fromPrismaComplianceChangeEventState } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  ChangeEventExecutorService,
  EXECUTION_ACTOR_KINDS,
} from "../../services/change-event-executor.service.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { ApproveChangeEventCommand } from "./approve-change-event.command.js";

/** States a customer may approve (a notification they chose to act on, or a plan awaiting them) or replay. */
const APPROVABLE_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
  COMPLIANCE_CHANGE_EVENT_STATES.COMPLETED,
];

@CommandHandler(ApproveChangeEventCommand)
export class ApproveChangeEventHandler implements ICommandHandler<ApproveChangeEventCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: ChangeEventExecutorService,
  ) {}

  /**
   * Business purpose: Let the owner say "yes, reassess now" to a change a monitor found, so the monitor never spends
   * their credits without their explicit decision (or their recorded opt-in).
   * Business rules:
   * - Tenant isolation: the event must belong to the caller's own monitor; another owner's event looks missing (404).
   * - Only an event awaiting approval, or a notified one (PLANNED) the customer chooses to run by hand, can be approved.
   *   Any other state is refused with EVENT_NOT_APPROVABLE (409).
   * - Approving again is idempotent: an event already executing or completed returns the same reassessment.
   * - Acknowledgements of unmapped and review rules are taken from the customer's body only; the reassessment is
   *   previewed again with the exact commits stored on the event and confirmed under the key `monitor:{event id}`.
   * - Other open events of a different kind (for example a legal change next to a Git change) join the same
   *   reassessment, so the customer is billed once.
   * Execution flow:
   * 1. Find the event for the owner and the monitor in the URL; check its state.
   * 2. Run it through the executor as a customer actor.
   * 3. Return the reassessment and the events it covers.
   * Failure cases:
   * - EVENT_NOT_FOUND (404), EVENT_NOT_APPROVABLE (409); preview and confirm problems (for example access lost,
   *   unacknowledged rules, payment required) propagate unchanged.
   * Side effects:
   * - Starts a reassessment and creates its target assessment through the shared preview/confirm services; records a run
   *   in the monitor ledger and moves the events to EXECUTING.
   */
  async execute(
    command: ApproveChangeEventCommand,
  ): Promise<ApproveChangeEventResponse> {
    const { ownerId, monitorId, eventId, body, correlationId } = command;
    const event = await this.prisma.complianceChangeEvent.findFirst({
      where: { id: eventId, monitorId, ownerId },
      select: { id: true, state: true },
    });
    if (!event) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND,
        correlationId,
      );
    }
    if (
      !APPROVABLE_STATES.includes(
        fromPrismaComplianceChangeEventState(event.state),
      )
    ) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
        correlationId,
      );
    }

    const result = await this.executor.execute([event.id], {
      kind: EXECUTION_ACTOR_KINDS.CUSTOMER,
      ownerId,
      correlationId,
      acknowledgedUnmappedRuleIds: body.acknowledgedUnmappedRuleIds,
      acknowledgedReviewRuleIds: body.acknowledgedReviewRuleIds,
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
    });
    if (!result.reassessmentId) {
      // A customer execution either starts/replays a reassessment or throws; this guards the contract.
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
        correlationId,
      );
    }
    return approveChangeEventResponseSchema.parse({
      eventId: event.id,
      reassessmentId: result.reassessmentId,
      targetAssessmentId: result.targetAssessmentId,
      mergedEventIds: result.mergedEventIds,
    });
  }
}
