import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";

import {
  fromPrismaAlertReason,
  fromPrismaAlertStatus,
  fromPrismaCandidateStatus,
  fromPrismaJobKind,
  fromPrismaSource,
  toPrismaAlertReason,
  toPrismaAlertStatus,
  toPrismaCandidateStatus,
  toPrismaJobKind,
  toPrismaSource,
} from "./discovery-status.mapper.js";

describe("legal discovery Prisma mappers", () => {
  it("round-trips every candidate status", () => {
    for (const status of Object.values(LEGAL_DISCOVERY_CANDIDATE_STATUSES)) {
      expect(fromPrismaCandidateStatus(toPrismaCandidateStatus(status))).toBe(
        status,
      );
    }
  });

  it("round-trips every source, job kind, alert status and alert reason", () => {
    for (const value of Object.values(LEGAL_DISCOVERY_SOURCES))
      expect(fromPrismaSource(toPrismaSource(value))).toBe(value);
    for (const value of Object.values(LEGAL_DISCOVERY_JOB_KINDS))
      expect(fromPrismaJobKind(toPrismaJobKind(value))).toBe(value);
    for (const value of Object.values(LEGAL_DISCOVERY_ALERT_STATUSES))
      expect(fromPrismaAlertStatus(toPrismaAlertStatus(value))).toBe(value);
    for (const value of Object.values(LEGAL_DISCOVERY_ALERT_REASONS))
      expect(fromPrismaAlertReason(toPrismaAlertReason(value))).toBe(value);
  });
});
