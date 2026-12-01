import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { AssessmentRuntimeControlOwner } from "../../application/ports/persistence/assessment-runtime-control-owner.port.js";
import { AssessmentHumanRequestSupport } from "./assessment-human-request-support.service.js";

/**
 * Business purpose: Verify customer ownership before exposing runtime control state.
 * Business rules: Preserve the existing assessment owner check and its masked not-found response.
 * Execution flow: 1. Open the read transaction. 2. Delegate the owner check to the existing assessment support.
 * Failure cases: Missing or unauthorized assessments propagate the existing owner-check error.
 * Side effects: Read-only database transaction; no runtime control state is changed.
 */
@Injectable()
export class PrismaAssessmentRuntimeControlOwner implements AssessmentRuntimeControlOwner {
  constructor(
    private readonly prisma: PrismaService,
    private readonly support: AssessmentHumanRequestSupport,
  ) {}

  /**
   * Business purpose: Authorize one owner-scoped runtime control read.
   * Business rules:
   * - The same customer and assessment relationship as before the port extraction applies.
   * Execution flow: 1. Start a transaction. 2. Run the existing owner guard with the request context.
   * Failure cases:
   * - The owner guard rejects missing, foreign, or ineligible assessments.
   * Side effects:
   * - Read-only database transaction.
   */
  async requireOwner(
    input: Parameters<AssessmentRuntimeControlOwner["requireOwner"]>[0],
  ): Promise<void> {
    // Why: Keep the owner guard and transaction boundary together after moving Prisma out of the handler.
    // How: Delegate to the same support method inside the same Prisma transaction.
    // Invariant: No control data is read until this promise resolves.
    await this.prisma.$transaction(async (tx) => {
      await this.support.requireOwner(tx, input);
    });
  }
}
