import { HttpStatus, RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants.js";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import type {
  LegalLibraryVersionList,
  LegalSourceVersionDetail,
} from "@lcsp/contracts/legal-source";
import { describe, expect, it, jest } from "@jest/globals";

import type { LegalSourceManagementService } from "../../application/services/legal-source-management.service.js";
import { RBAC_METADATA_KEY } from "../../../../platform/rbac/decorators/rbac-metadata.js";
import { RbacGuard } from "../../../../platform/rbac/rbac.guard.js";
import { LegalSourceAdminController } from "./legal-source-admin.controller.js";

describe("LegalSourceAdminController source-level routes", () => {
  it("source routes no longer exist", () => {
    // Why: The single legal library has no parent Legal Source to list, create, rename, archive or version.
    // How: Read every handler's route metadata from the controller prototype.
    // Invariant: Only version-level routes remain under the admin legal-source controller.
    const paths = Object.getOwnPropertyNames(
      LegalSourceAdminController.prototype,
    )
      .map((name) => {
        const handler = Object.getOwnPropertyDescriptor(
          LegalSourceAdminController.prototype,
          name,
        )?.value as object | undefined;
        return handler
          ? (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined)
          : undefined;
      })
      .filter((path): path is string => typeof path === "string");

    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => path.startsWith("legal-sources"))).toEqual(
      [],
    );
    for (const removed of [
      "list",
      "create",
      "detail",
      "update",
      "deletionImpact",
      "deleteSource",
      "createVersion",
    ]) {
      expect(
        Object.getOwnPropertyNames(LegalSourceAdminController.prototype),
      ).not.toContain(removed);
    }
  });
});

describe("LegalSourceAdminController library version routes", () => {
  const route = (name: string) =>
    Object.getOwnPropertyDescriptor(LegalSourceAdminController.prototype, name)
      ?.value as object;

  it("lists and creates library versions behind the Admin role guard with success envelopes", async () => {
    const list: LegalLibraryVersionList = {
      items: [],
      canCreateVersion: true,
      openDraftVersionId: null,
    };
    const draft = {
      id: "3f0f6c1e-4a52-4a3e-9d0e-0c5f1b8f7a11",
    } as LegalSourceVersionDetail;
    const management = {
      listVersions: jest
        .fn<LegalSourceManagementService["listVersions"]>()
        .mockResolvedValue(list),
      createNextVersion: jest
        .fn<LegalSourceManagementService["createNextVersion"]>()
        .mockResolvedValue(draft),
    };
    const controller = new LegalSourceAdminController(
      management as never,
      {} as never,
    );
    const request = {
      correlationId: "corr-library-1",
      rbacContext: { userId: "admin-user" },
    } as never;

    expect(
      Reflect.getMetadata(RBAC_METADATA_KEY, LegalSourceAdminController),
    ).toEqual({ type: "roles", roles: [AUTH_USER_ROLES.admin] });
    expect(
      Reflect.getMetadata(GUARDS_METADATA, LegalSourceAdminController),
    ).toEqual([RbacGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, route("listVersions"))).toBe(
      "legal-source-versions",
    );
    expect(Reflect.getMetadata(METHOD_METADATA, route("listVersions"))).toBe(
      RequestMethod.GET,
    );
    expect(Reflect.getMetadata(PATH_METADATA, route("createNextVersion"))).toBe(
      "legal-source-versions",
    );
    expect(
      Reflect.getMetadata(METHOD_METADATA, route("createNextVersion")),
    ).toBe(RequestMethod.POST);
    expect(
      Reflect.getMetadata(HTTP_CODE_METADATA, route("createNextVersion")),
    ).toBe(HttpStatus.CREATED);

    await expect(controller.listVersions()).resolves.toEqual({
      ok: true,
      data: list,
    });
    await expect(
      controller.createNextVersion({ basedOnVersionId: undefined }, request),
    ).resolves.toEqual({ ok: true, data: draft });
    expect(management.createNextVersion).toHaveBeenCalledWith({
      actorId: "admin-user",
      correlationId: "corr-library-1",
      request: { basedOnVersionId: undefined },
    });
  });

  it("declares the collection routes before the :versionId routes", () => {
    const names = Object.getOwnPropertyNames(
      LegalSourceAdminController.prototype,
    );
    const firstVersionIdRoute = names.findIndex((name) =>
      String(
        Reflect.getMetadata(PATH_METADATA, route(name) ?? {}) ?? "",
      ).startsWith("legal-source-versions/:versionId"),
    );
    expect(firstVersionIdRoute).toBeGreaterThan(-1);
    expect(names.indexOf("listVersions")).toBeGreaterThan(-1);
    expect(names.indexOf("listVersions")).toBeLessThan(firstVersionIdRoute);
    expect(names.indexOf("createNextVersion")).toBeLessThan(
      firstVersionIdRoute,
    );
  });
});
