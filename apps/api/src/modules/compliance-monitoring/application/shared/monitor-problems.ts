import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceMonitoringErrorCode,
} from "@lcsp/contracts/compliance-monitoring";
import { HttpStatus, type HttpException } from "@nestjs/common";

import { problemException } from "../../../../platform/http/filters/error.factory.js";

/** HTTP status of every monitoring problem; the response body repeats the same status in `problem.status`. */
export const COMPLIANCE_MONITORING_PROBLEM_STATUS = {
  [COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_FOUND]: HttpStatus.NOT_FOUND,
  [COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE]:
    HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_ALREADY_EXISTS]:
    HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_STALE]: HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_PAUSED]: HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.EVENT_NOT_APPROVABLE]: HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.WEBHOOK_REPLAY]: HttpStatus.CONFLICT,
  [COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE]:
    HttpStatus.UNPROCESSABLE_ENTITY,
  [COMPLIANCE_MONITORING_ERROR_CODES.BRANCH_REQUIRED]:
    HttpStatus.UNPROCESSABLE_ENTITY,
  [COMPLIANCE_MONITORING_ERROR_CODES.AUTO_REASSESS_NOT_CONSENTED]:
    HttpStatus.UNPROCESSABLE_ENTITY,
  [COMPLIANCE_MONITORING_ERROR_CODES.BUDGET_POLICY_REQUIRED]:
    HttpStatus.UNPROCESSABLE_ENTITY,
  [COMPLIANCE_MONITORING_ERROR_CODES.REQUEST_INVALID]:
    HttpStatus.UNPROCESSABLE_ENTITY,
  [COMPLIANCE_MONITORING_ERROR_CODES.WEBHOOK_SIGNATURE_INVALID]:
    HttpStatus.UNAUTHORIZED,
  [COMPLIANCE_MONITORING_ERROR_CODES.RATE_LIMITED]:
    HttpStatus.TOO_MANY_REQUESTS,
} as const satisfies Record<ComplianceMonitoringErrorCode, HttpStatus>;

/**
 * Business purpose: Build the single problem exception every monitoring failure is reported through.
 * Business rules:
 * - The HTTP status is fixed per code so clients can rely on code and status together.
 * Execution flow:
 * 1. Look up the status of the code.
 * 2. Build the shared problem exception.
 * Failure cases:
 * - None; this only constructs the exception the caller throws.
 * Side effects:
 * - None; nothing is thrown, logged or written here.
 */
export function monitoringProblem(
  code: ComplianceMonitoringErrorCode,
  correlationId: string,
): HttpException {
  return problemException(code, correlationId, {
    status: COMPLIANCE_MONITORING_PROBLEM_STATUS[code],
  });
}
