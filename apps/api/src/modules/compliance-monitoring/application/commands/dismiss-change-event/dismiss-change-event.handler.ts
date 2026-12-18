import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceChangeEvent,
  type ComplianceChangeEventState,
} from "@lcsp/contracts/compliance-monitoring";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  fromPrismaComplianceChangeEventState,
  toPrismaComplianceChangeEventState,
} from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { FreshnessProjectorService } from "../../services/freshness-projector.service.js";
import { toChangeEventView } from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { lockMonitor } from "../../shared/monitor-transitions.js";
import { DismissChangeEventCommand } from "./dismiss-change-event.command.js";

/** States an owner may dismiss: anything still waiting for a decision. */
const DISMISSABLE_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
  COMPLIANCE_CHANGE_EVENT_STATES.READY,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
];

@CommandHandler(DismissChangeEventCommand)
export class DismissChangeEventHandler implements ICommandHandler<DismissChangeEventCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projector: FreshnessProjectorService,
  ) {}

  /**
   * Business purpose: Let the owner say "not now" to a change a monitor found, so it stops asking for approval without
   * a reassessment being started or billed.
   * Business rules:
   * - Tenant isolation: only the caller's own monitor's event can be dismissed; another owner's looks missing (404).
   * - Only an event still waiting for a decision can be dismissed; one already executing, completed, failed or
   *   superseded is refused with EVENT_NOT_APPROVABLE (409). Dismissing twice is idempotent.
   * - Dismissal never touches the baseline assessment; it only closes the event and refreshes the monitor's freshness.
   * Execution flow:
   * 1. Lock the owner's monitor and read the event.
   * 2. Return an already dismissed event unchanged; reject non-dismissable states.
   * 3. Mark the event DISMISSED and re-project freshness.
   * Failure cases:
   * - EVENT_NOT_FOUND (404), EVENT_NOT_APPROVABLE (409).
   * Side effects:
   * - Updates one change event and the monitor's stored freshness in one transaction; nothing is billed.
   */
  async execute(
    command: DismissChangeEventCommand,
  ): Promise<ComplianceChangeEvent> {
    const { ownerId, monitorId, eventId, correlationId } = command;
    return this.prisma.$transaction(async (tx) => {
      if (!(await lockMonitor(tx, { ownerId, monitorId }))) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND,
          correlationId,
        );
      }
      const event = await tx.complianceChangeEvent.findFirst({
        where: { id: eventId, monitorId, ownerId },
      });
      if (!event) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND,
          correlationId,
        );
      }
      const state = fromPrismaComplianceChangeEventState(event.state);
      if (state === COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED) {
        return toChangeEventView(event);
      }
      if (!DISMISSABLE_STATES.includes(state)) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE,
          correlationId,
        );
      }
      await tx.complianceChangeEvent.updateMany({
        where: { id: eventId, monitorId, ownerId, state: event.state },
        data: {
          state: toPrismaComplianceChangeEventState(
            COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED,
          ),
        },
      });
      await this.projector.project(tx, {
        ownerId,
        monitorId,
        now: new Date(),
      });
      const dismissed = await tx.complianceChangeEvent.findFirstOrThrow({
        where: { id: eventId, monitorId, ownerId },
      });
      return toChangeEventView(dismissed);
    });
  }
}
