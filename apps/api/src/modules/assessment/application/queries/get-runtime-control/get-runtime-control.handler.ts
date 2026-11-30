import { Inject } from "@nestjs/common";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";
import { AssessmentRuntimeControlService } from "../../../../../platform/runtime-events/assessment-runtime-control.service.js";
import {
  ASSESSMENT_RUNTIME_CONTROL_OWNER,
  type AssessmentRuntimeControlOwner,
} from "../../ports/persistence/assessment-runtime-control-owner.port.js";
import { GetRuntimeControlQuery } from "./get-runtime-control.query.js";
@QueryHandler(GetRuntimeControlQuery)
export class GetRuntimeControlHandler implements IQueryHandler<GetRuntimeControlQuery> {
  constructor(
    private readonly controls: AssessmentRuntimeControlService,
    @Inject(ASSESSMENT_RUNTIME_CONTROL_OWNER)
    private readonly owner: AssessmentRuntimeControlOwner,
  ) {}
  /**
   * Business purpose: Return the current runtime-control state to the assessment owner.
   * Business rules:
   * - Customer ownership must be proven before exposing control state.
   * Execution flow: 1. Check owner access through the persistence port. 2. Read current control state.
   * Failure cases:
   * - Owner denial propagates unchanged and prevents the control read.
   * Side effects:
   * - Read-only access to assessment ownership and runtime control state.
   */
  async execute(query: GetRuntimeControlQuery) {
    // Why: Keep authorization before the control read while removing Prisma from application code.
    // How: The owner port owns the existing read transaction and owner guard.
    // Invariant: The control state is never returned before owner authorization succeeds.
    await this.owner.requireOwner(query);
    return this.controls.current(query.assessmentId);
  }
}
