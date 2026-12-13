import "reflect-metadata";
import { describe, expect, it, jest } from "@jest/globals";

import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { AssessmentReassessmentController } from "./assessment-reassessment.controller.js";

const ASSESSMENT_ID = "11111111-1111-4111-8111-111111111111";
const req = {
  rbacContext: { userId: "owner-1" },
  correlationId: "cid-1",
} as never;

function harness() {
  const plans = {
    preview: jest.fn((..._a: unknown[]) => Promise.resolve({ planId: "p" })),
  };
  const confirmation = {
    confirm: jest.fn((..._a: unknown[]) =>
      Promise.resolve({ reassessmentId: "r" }),
    ),
  };
  const lineage = {
    listChildren: jest.fn((..._a: unknown[]) => Promise.resolve([])),
    getOrigin: jest.fn((..._a: unknown[]) => Promise.resolve(null)),
    listContextCandidates: jest.fn((..._a: unknown[]) => Promise.resolve([])),
  };
  const options = {
    getOptions: jest.fn((..._a: unknown[]) => Promise.resolve({ rules: [] })),
  };
  const controller = new AssessmentReassessmentController(
    plans as never,
    confirmation as never,
    lineage as never,
    options as never,
  );
  return { controller, plans, confirmation, lineage, options };
}

describe("AssessmentReassessmentController", () => {
  it("is guarded by RBAC and routed under the assessment", () => {
    expect(Reflect.getMetadata("path", AssessmentReassessmentController)).toBe(
      "assessments/:assessmentId",
    );
    expect(
      Reflect.getMetadata("__guards__", AssessmentReassessmentController),
    ).toContain(RbacGuard);
  });

  it("previews for the authenticated owner and wraps the result in the success envelope", async () => {
    const { controller, plans } = harness();
    const body = { any: "validated" } as never;
    await expect(controller.preview(ASSESSMENT_ID, body, req)).resolves.toEqual(
      {
        ok: true,
        data: { planId: "p" },
      },
    );
    expect(plans.preview).toHaveBeenCalledWith({
      baseAssessmentId: ASSESSMENT_ID,
      ownerId: "owner-1",
      correlationId: "cid-1",
      request: body,
    });
  });

  it("confirms for the authenticated owner and never takes the owner from the body", async () => {
    const { controller, confirmation } = harness();
    const body = { planId: "x", ownerId: "attacker" } as never;
    await controller.confirm(ASSESSMENT_ID, body, req);
    expect(confirmation.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: "owner-1",
        baseAssessmentId: ASSESSMENT_ID,
      }),
    );
  });

  it("serves the create-screen options for the authenticated owner only", async () => {
    const { controller, options } = harness();
    await expect(
      controller.reassessmentOptions(ASSESSMENT_ID, req),
    ).resolves.toEqual({ ok: true, data: { rules: [] } });
    expect(options.getOptions).toHaveBeenCalledWith(
      ASSESSMENT_ID,
      "owner-1",
      "cid-1",
    );
  });

  it("serves lineage reads through the envelope", async () => {
    const { controller, lineage } = harness();
    await expect(controller.children(ASSESSMENT_ID, req)).resolves.toEqual({
      ok: true,
      data: [],
    });
    await expect(controller.origin(ASSESSMENT_ID, req)).resolves.toEqual({
      ok: true,
      data: null,
    });
    expect(lineage.listChildren).toHaveBeenCalledWith(
      ASSESSMENT_ID,
      "owner-1",
      "cid-1",
    );
    expect(lineage.getOrigin).toHaveBeenCalledWith(
      ASSESSMENT_ID,
      "owner-1",
      "cid-1",
    );
    await expect(
      controller.contextCandidates(ASSESSMENT_ID, req),
    ).resolves.toEqual({
      ok: true,
      data: [],
    });
    expect(lineage.listContextCandidates).toHaveBeenCalledWith(
      ASSESSMENT_ID,
      "owner-1",
      "cid-1",
    );
  });
});
