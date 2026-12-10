import { describe, expect, it, jest } from "@jest/globals";
import { AUDIT_EVENT_TYPES, AUDIT_EXPORT_KINDS } from "@lcsp/contracts/audit";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import type { Response } from "express";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { AuthenticatedRequest } from "../../../../platform/rbac/interfaces/authenticated-request.interface.js";
import type { AssessmentAgentLogExportLoader } from "../../infrastructure/persistence/assessment-agent-log-export.loader.js";
import { AssessmentAgentLogExportController } from "./assessment-agent-log-export.controller.js";

describe("AssessmentAgentLogExportController", () => {
  it("streams structured agent log JSON with integrity headers and audit log", async () => {
    type AgentLogExport = Awaited<
      ReturnType<AssessmentAgentLogExportLoader["load"]>
    >;
    type ExportFixture = Pick<AgentLogExport, "schemaVersion" | "integrity"> & {
      assessment: Pick<AgentLogExport["assessment"], "assessmentId">;
    };

    const mockExport: ExportFixture = {
      schemaVersion: "assessment.agent-log.v1",
      assessment: { assessmentId: "assessment-1" },
      integrity: {
        provenanceSha256: "prov-sha-abc",
        contentSha256: "content-sha-xyz",
      },
    };

    const mockLoader = {
      load: jest
        .fn<
          (
            input: Parameters<AssessmentAgentLogExportLoader["load"]>[0],
          ) => Promise<ExportFixture>
        >()
        .mockResolvedValue(mockExport),
    };

    const mockAudit = {
      write: jest
        .fn<AuditWriterService["write"]>()
        .mockResolvedValue(undefined),
    };

    const controller = new AssessmentAgentLogExportController(
      mockLoader as unknown as AssessmentAgentLogExportLoader,
      mockAudit as unknown as AuditWriterService,
    );

    const headers: Record<string, string> = {};
    const mockResponse: Pick<Response, "setHeader"> = {
      setHeader: jest.fn<Response["setHeader"]>((name, value) => {
        headers[name] = String(value);
        return mockResponse as Response;
      }),
    };

    const mockRequest = {
      correlationId: "corr-agent-log-1",
      rbacContext: {
        userId: "customer-1",
        sessionId: "sess-1",
        role: AUTH_USER_ROLES.customer,
        scope: null,
      },
    } satisfies Pick<AuthenticatedRequest, "correlationId" | "rbacContext">;

    const result = await controller.download(
      "assessment-1",
      mockRequest as AuthenticatedRequest,
      mockResponse as Response,
    );

    expect(mockLoader.load).toHaveBeenCalledWith({
      assessmentId: "assessment-1",
      sessionUserId: "customer-1",
      subjectRole: AUTH_USER_ROLES.customer,
      correlationId: "corr-agent-log-1",
    });

    expect(headers["Cache-Control"]).toBe("private, no-store");
    expect(headers["X-Content-Fingerprint-Sha256"]).toBe("prov-sha-abc");
    expect(headers["X-Checksum-Sha256"]).toBeDefined();
    expect(headers.ETag).toBe(`"${headers["X-Checksum-Sha256"]}"`);

    expect(mockAudit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: AUDIT_EVENT_TYPES.sessionExported,
        assessmentId: "assessment-1",
        actorId: "customer-1",
        payload: expect.objectContaining({
          exportKind: AUDIT_EXPORT_KINDS.agentLogJson,
          schemaVersion: "assessment.agent-log.v1",
        }),
      }),
    );

    expect(result).toBeDefined();
  });
});
