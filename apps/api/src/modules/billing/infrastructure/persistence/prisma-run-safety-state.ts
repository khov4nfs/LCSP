import { z } from "zod";
import { Prisma } from "@prisma/client";
import {
  RUN_SAFETY_ATTEMPT_STATES,
  runSafetyBudgetSchema,
} from "@lcsp/contracts/billing";

// Validate persisted JSON at the boundary; malformed exposure must never become zero allowance.
const attemptSchema = z.object({
  runId: z.string(),
  attemptId: z.string(),
  state: z.enum(RUN_SAFETY_ATTEMPT_STATES),
  identity: z.record(z.string(), z.string()),
  inputExposure: z.string().regex(/^\d+$/),
  outputExposure: z.string().regex(/^\d+$/),
  usage: z
    .record(z.string(), z.union([z.number(), z.string()]))
    .nullable()
    .optional(),
  history: z.array(z.unknown()),
});
const stateSchema = z
  .object({
    runId: z.string(),
    fingerprint: z.string(),
    envelope: runSafetyBudgetSchema,
    stopped: z.string().nullable(),
    attempts: z.array(attemptSchema),
  })
  .passthrough();
type State = z.infer<typeof stateSchema>;
type Attempt = Omit<
  z.infer<typeof attemptSchema>,
  "inputExposure" | "outputExposure"
> & { inputExposure: bigint; outputExposure: bigint };

/** Persistence boundary for the existing run safety protocol; caller holds the per-run transaction lock. */
export class PrismaRunSafetyState {
  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly runId: string,
  ) {}
  /**
   * Business purpose: Recover the run's durable safety journal after worker replacement.
   * Business rules:
   * - Only the supplied run owns this metadata; corrupt state never grants new allowance.
   * Execution flow: 1. Read the run. 2. Validate its stored state or return absent.
   * Failure cases:
   * - Invalid persisted JSON rejects the enclosing operation.
   * Side effects:
   * - Read-only query within the caller's serialized transaction.
   */
  async read() {
    const row = await this.tx.ruleSetPreparationRun.findUnique({
      where: { id: this.runId },
      select: { runSafetyState: true },
    });
    if (!row?.runSafetyState) return null;
    const state = stateSchema.parse(row.runSafetyState);
    if (
      state.runId !== this.runId ||
      state.attempts.some((a) => a.runId !== this.runId)
    )
      throw new Error("Run safety owner mismatch");
    return state;
  }
  /**
   * Business purpose: Persist one complete run safety state without separate budget/attempt tables.
   * Business rules:
   * - The caller must hold the run advisory lock; bigint exposure is stored as decimal text.
   * Execution flow: 1. Validate state. 2. Serialize JSON. 3. Update the existing run.
   * Failure cases:
   * - Missing owner or invalid state aborts the transaction.
   * Side effects:
   * - Updates run metadata only; no admission authority, wallet or provider dispatch.
   */
  private async save(state: State) {
    const validated = stateSchema.parse(state);
    await this.tx.ruleSetPreparationRun.update({
      where: { id: this.runId },
      data: {
        runSafetyState: JSON.parse(
          JSON.stringify(validated),
        ) as Prisma.InputJsonValue,
      },
    });
    return validated;
  }
  /**
   * Business purpose: Pin a new run budget before any governed attempt.
   * Business rules:
   * - First initialization creates an empty journal under the existing run lock.
   * Execution flow: 1. Assemble the envelope and fingerprint. 2. Persist on the preparation run.
   * Failure cases:
   * - Invalid envelope or missing run rejects initialization.
   * Side effects:
   * - Writes run metadata; never resets an existing journal through this operation.
   */
  async initialize(data: {
    fingerprint: string;
    envelope: z.infer<typeof runSafetyBudgetSchema>;
  }) {
    if (await this.read()) throw new Error("Run safety already initialized");
    return this.save({
      runId: this.runId,
      ...data,
      stopped: null,
      attempts: [],
    });
  }
  /**
   * Business purpose: Return exact per-attempt exposure to the runtime safety decision.
   * Business rules:
   * - Decimal strings become bigint without precision loss; attempt ordering is stable.
   * Execution flow: 1. Read the validated journal. 2. Project attempts in identity order.
   * Failure cases:
   * - Corrupt persisted state rejects rather than presenting an empty budget.
   * Side effects:
   * - Read-only; no wallet or invocation state transition.
   */
  async attempts(): Promise<Attempt[]> {
    const state = await this.read();
    return (state?.attempts ?? [])
      .map((a) => ({
        ...a,
        inputExposure: BigInt(a.inputExposure),
        outputExposure: BigInt(a.outputExposure),
      }))
      .sort((a, b) => a.attemptId.localeCompare(b.attemptId));
  }
  /**
   * Business purpose: Add or advance a physical attempt in its owner's safety journal.
   * Business rules:
   * - Application decisions remain in the service; only the identified attempt is replaced.
   * Execution flow: 1. Read state. 2. Merge one attempt. 3. Persist under the caller's lock.
   * Failure cases:
   * - Missing budget or incomplete attempt rejects persistence.
   * Side effects:
   * - Rewrites run JSON atomically; no provider retry or financial mutation.
   */
  async writeAttempt(attemptId: string, data: Partial<Attempt>) {
    const state = await this.read();
    if (!state) throw new Error("Missing run safety state");
    const previous = state.attempts.find((a) => a.attemptId === attemptId);
    const merged = { ...previous, ...data, runId: this.runId, attemptId };
    const attempt = attemptSchema.parse({
      ...merged,
      inputExposure: merged.inputExposure?.toString(),
      outputExposure: merged.outputExposure?.toString(),
    });
    // Replace only this attempt; preserve every unresolved exposure and all other journal entries.
    return this.save({
      ...state,
      attempts: [
        ...state.attempts.filter((a) => a.attemptId !== attemptId),
        attempt,
      ],
    });
  }
  /**
   * Business purpose: Persist a provider-bound breach stop across replacement workers.
   * Business rules:
   * - The stop reason changes no attempt exposure or financial admission.
   * Execution flow: 1. Read the journal. 2. Store the canonical stop reason.
   * Failure cases:
   * - An absent journal rejects the update.
   * Side effects:
   * - Updates run metadata within the existing transaction.
   */
  async stop(reason: string) {
    const state = await this.read();
    if (!state) throw new Error("Missing run safety state");
    return this.save({ ...state, stopped: reason });
  }
}
