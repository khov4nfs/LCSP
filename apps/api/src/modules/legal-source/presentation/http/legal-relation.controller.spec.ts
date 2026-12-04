import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants.js";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  LEGAL_RELATION_REVIEW_STATES,
  type LegalDocumentRelationView,
} from "@lcsp/contracts/legal-source";
import { describe, expect, it, jest } from "@jest/globals";

import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import type { LegalRelationService } from "../../application/services/legal-relation.service.js";
import { LegalRelationController } from "./legal-relation.controller.js";

const versionId = "3f0f6c1e-4a52-4a3e-9d0e-0c5f1b8f7a11";
const relationId = "a".repeat(64);
const view = { id: relationId } as LegalDocumentRelationView;
const request = {
  correlationId: "corr-relation-1",
  rbacContext: { userId: "admin-user" },
} as never;
const route = (name: string) =>
  Object.getOwnPropertyDescriptor(LegalRelationController.prototype, name)
    ?.value as object;

describe("LegalRelationController", () => {
  it("is guarded for admins only", () => {
    expect(
      Reflect.getMetadata(RBAC_METADATA_KEY, LegalRelationController),
    ).toEqual({ type: "roles", roles: [AUTH_USER_ROLES.admin] });
    expect(
      Reflect.getMetadata(GUARDS_METADATA, LegalRelationController),
    ).toEqual([RbacGuard]);
  });

  it("exposes list and review routes under the version", () => {
    expect(Reflect.getMetadata(PATH_METADATA, route("list"))).toBe(
      "legal-source-versions/:versionId/relations",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, route("list"))).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, route("review"))).toBe(
      "legal-source-versions/:versionId/relations/:relationId/review",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, route("review"))).toBe(
      RequestMethod.POST,
    );
  });

  it("returns the success envelope for list and passes the query through", async () => {
    const relations = {
      list: jest.fn<LegalRelationService["list"]>().mockResolvedValue([view]),
    };
    const controller = new LegalRelationController(relations as never);
    const query = { direction: "BOTH" as const };
    await expect(controller.list(versionId, query, request)).resolves.toEqual({
      ok: true,
      data: [view],
    });
    expect(relations.list).toHaveBeenCalledWith(
      versionId,
      query,
      "corr-relation-1",
    );
  });

  it("returns the success envelope for review with the actor attributed", async () => {
    const relations = {
      review: jest.fn<LegalRelationService["review"]>().mockResolvedValue(view),
    };
    const controller = new LegalRelationController(relations as never);
    await expect(
      controller.review(
        versionId,
        relationId,
        { decision: LEGAL_RELATION_REVIEW_STATES.CONFIRMED },
        request,
      ),
    ).resolves.toEqual({ ok: true, data: view });
    expect(relations.review).toHaveBeenCalledWith({
      versionId,
      relationId,
      decision: LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
      actorId: "admin-user",
      correlationId: "corr-relation-1",
    });
  });
});
