import "reflect-metadata";
import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import { AssessmentComparisonController } from "./assessment-comparison.controller.js";

const req = {
  rbacContext: { userId: "owner" },
  correlationId: "trace",
} as never;

describe("assessment comparison HTTP boundary", () => {
  it("requires the customer role and forwards owner and correlation identity", async () => {
    const compare = jest
      .fn<(_input: unknown) => Promise<{ rules: unknown[] }>>()
      .mockResolvedValue({ rules: [] });
    const controller = new AssessmentComparisonController(
      { compare } as never,
      {} as never,
    );
    expect(
      Reflect.getMetadata("__guards__", AssessmentComparisonController),
    ).toContain(RbacGuard);
    expect(
      Reflect.getMetadata(RBAC_METADATA_KEY, AssessmentComparisonController),
    ).toEqual({ type: "roles", roles: [AUTH_USER_ROLES.customer] });
    await expect(controller.compare("base", "target", req)).resolves.toEqual({
      ok: true,
      data: { rules: [] },
    });
    expect(compare).toHaveBeenCalledWith({
      baseAssessmentId: "base",
      targetAssessmentId: "target",
      ownerId: "owner",
      correlationId: "trace",
    });
  });

  it("returns the export as a JSON attachment with a digest of its bytes", async () => {
    const exportComparison = jest.fn(() =>
      Promise.resolve({
        filename: "comparison.json",
        content: Buffer.from("{}"),
        contentSha256: "digest",
      }),
    );
    const controller = new AssessmentComparisonController(
      { exportComparison } as never,
      {} as never,
    );
    const setHeader = jest.fn<(_name: string, _value: string) => void>();
    const stream = await controller.exportComparison("base", "target", req, {
      setHeader,
    } as never);
    expect(stream.getHeaders()).toMatchObject({
      type: "application/json",
      disposition: 'attachment; filename="comparison.json"',
      length: 2,
    });
    expect(setHeader).toHaveBeenCalledWith("X-Content-SHA256", "digest");
    let bytes = "";
    for await (const chunk of stream.getStream() as AsyncIterable<Buffer>)
      bytes += chunk.toString("utf8");
    expect(bytes).toEqual("{}");
  });
});
