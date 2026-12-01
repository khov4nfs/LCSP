import { randomUUID } from "node:crypto";
import { AGENT_EXECUTION_STATES } from "@lcsp/contracts/assessment";
import { RULE_SET_PREPARATION_SYSTEM_ACTOR } from "@lcsp/contracts/compliance-rule-set";
import {
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES,
  ASSESSMENT_RUNTIME_RUN_STATUSES,
} from "@lcsp/contracts/evidence";
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";
import { AgentExecutionState } from "@prisma/client";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { CancelRuleSetPreparationCommand } from "../../application/commands/cancel-rule-set-preparation/cancel-rule-set-preparation.command.js";
import { PublishAgentStreamEventCommand } from "../../../assessment/application/commands/publish-agent-stream-event/publish-agent-stream-event.command.js";

const POLL_INTERVAL_MS = 30_000;
const BATCH_SIZE = 25;
const DEFAULT_TIMEOUT_SECONDS = 900;

/**
 * Business purpose: Recover selected-rule runs that exceed the operational execution deadline.
 * Business rules:
 * - Only started, RUNNING selected-rule revisions qualify; full-source runs and completed results are untouched.
 * - Reuse the audited cancellation command and its publication fence. Native stop confirmation remains mandatory.
 * - Never redispatch a timed-out run or directly mark it terminal.
 * Execution flow:
 * 1. Periodically inspect a bounded page of overdue selected runs.
 * 2. Request cancellation through the existing command, then expose a safe deadline observation.
 * Failure cases:
 * - Runtime or database outages leave cancellation pending or the run eligible for another sweep.
 * Side effects:
 * - Requests audited cancellation; native cancellation service owns subsequent execution settlement.
 */
@Injectable()
export class SelectedPreparationDeadlineService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(SelectedPreparationDeadlineService.name);
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private cursor: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly commands: CommandBus,
  ) {}

  /**
   * Business purpose: Start bounded deadline reconciliation after command handlers are registered.
   * Business rules:
   * - Each API instance schedules one timer. The cancellation command serializes concurrent decisions.
   * Execution flow:
   * 1. Schedule periodic sweeps.
   * 2. Inspect recovered runs immediately.
   * Failure cases:
   * - The next sweep can retry work after a poll failure.
   * Side effects:
   * - Starts a timer and reads persisted run state.
   */
  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.poll(), POLL_INTERVAL_MS);
    void this.poll();
  }

  /**
   * Business purpose: Stop scheduling sweeps when the API is shutting down.
   * Business rules:
   * - Persisted cancellation requests survive shutdown.
   * Execution flow:
   * 1. Clear the timer.
   * 2. Release its local handle.
   * Failure cases:
   * - Shutdown can proceed even if the timer was never initialized.
   * Side effects:
   * - Stops local polling without altering run state.
   */
  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Business purpose: Request safe cancellation for expired selected-rule execution.
   * Business rules:
   * - Default to 15 minutes when no positive integer configuration is supplied.
   * - The cutoff uses persisted start time, not browser activity or provider heartbeat.
   * - Cancel through the system actor and existing row-lock protocol; never bypass native stop.
   * Execution flow:
   * 1. Compute cutoff and query one bounded page of overdue selected runs.
   * 2. Advance the scan cursor so a failing run cannot starve later ones.
   * 3. Request cancellation and publish an observation only when cancellation is pending.
   * Failure cases:
   * - Concurrent completion, unavailable DB or command failures leave accepted results untouched.
   * Side effects:
   * - Sends an audited cancellation request and optional safe activity event.
   */
  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const raw = process.env.LCSP_SELECTED_RULE_RUN_TIMEOUT_SECONDS?.trim();
      const configured = raw ? Number(raw) : DEFAULT_TIMEOUT_SECONDS;
      const seconds =
        Number.isSafeInteger(configured) &&
        configured > 0 &&
        configured <= 86_400
          ? configured
          : DEFAULT_TIMEOUT_SECONDS;
      const overdue = await this.prisma.ruleSetPreparationRun.findMany({
        where: {
          executionState: AgentExecutionState.RUNNING,
          startedAt: { lte: new Date(Date.now() - seconds * 1_000) },
          selectedRuleResult: { isNot: null },
          ...(this.cursor ? { id: { gt: this.cursor } } : {}),
        },
        orderBy: { id: "asc" },
        take: BATCH_SIZE,
        select: { id: true, correlationId: true },
      });
      this.cursor =
        overdue.length === BATCH_SIZE ? (overdue.at(-1)?.id ?? null) : null;
      for (const run of overdue) {
        try {
          const result = await this.commands.execute(
            new CancelRuleSetPreparationCommand(
              run.id,
              run.correlationId,
              RULE_SET_PREPARATION_SYSTEM_ACTOR,
            ),
          );
          if (result.executionState !== AGENT_EXECUTION_STATES.CANCEL_REQUESTED)
            continue;
          await this.commands.execute(
            new PublishAgentStreamEventCommand(
              {
                event_id: randomUUID(),
                run_id: run.id,
                preparation_run_id: run.id,
                correlation_id: run.correlationId,
                event_type: ASSESSMENT_AGENT_STREAM_EVENT_TYPES.customProgress,
                source: "system",
                status: ASSESSMENT_RUNTIME_RUN_STATUSES.completed,
                data: {
                  activity_kind: "SELECTED_RULE_DEADLINE_STOP_REQUESTED",
                },
              },
              run.correlationId,
            ),
          );
        } catch (error) {
          this.logger.warn(
            "Selected preparation deadline reconciliation incomplete",
            {
              errorType: error instanceof Error ? error.name : "UnknownError",
            },
          );
        }
      }
    } catch (error) {
      this.logger.warn("Selected preparation deadline sweep failed", {
        errorType: error instanceof Error ? error.name : "UnknownError",
      });
    } finally {
      this.polling = false;
    }
  }
}
