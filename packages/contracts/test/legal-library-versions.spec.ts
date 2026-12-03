import { describe, expect, it } from "@jest/globals";
import * as legalSourceContracts from "../src/legal-source/index.ts";
import {
  LEGAL_LIBRARY_VERSION_LABEL_PREFIX,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES,
  activeLegalLibrarySchema,
  createLegalSourceVersionRequestSchema,
  legalLibraryVersionListSchema,
  legalSourceVersionDetailSchema,
} from "../src/legal-source/management.ts";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "../src/legal-source/statuses.ts";

const summary = {
  id: "version-1",
  version: "legal-library.v1",
  status: LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
  basedOnVersionId: null,
  createdAt: "2026-12-03T00:00:00.000Z",
  activatedAt: null,
  documentCount: 0,
  readyDocumentCount: 0,
  chunkCount: 0,
};

describe("legal library version list contract", () => {
  it("exposes the version label prefix", () => {
    expect(LEGAL_LIBRARY_VERSION_LABEL_PREFIX).toBe("legal-library");
  });

  it("parses an empty list", () => {
    const empty = {
      items: [],
      canCreateVersion: true,
      openDraftVersionId: null,
    };
    expect(legalLibraryVersionListSchema.parse(empty)).toEqual(empty);
  });

  it("parses a list with one summary", () => {
    const list = {
      items: [summary],
      canCreateVersion: false,
      openDraftVersionId: "version-1",
    };
    expect(legalLibraryVersionListSchema.parse(list)).toEqual(list);
  });

  it("rejects an extra key", () => {
    expect(
      legalLibraryVersionListSchema.safeParse({
        items: [],
        canCreateVersion: true,
        openDraftVersionId: null,
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it("keeps the create-version request shape", () => {
    const basedOnVersionId = "7b0f9a52-6a4e-4a43-9a3b-0d2f1b7d5c11";
    expect(createLegalSourceVersionRequestSchema.parse({})).toEqual({});
    expect(
      createLegalSourceVersionRequestSchema.parse({ basedOnVersionId }),
    ).toEqual({ basedOnVersionId });
  });
});

describe("single legal library contracts carry no parent source", () => {
  const detail = {
    ...summary,
    documents: [],
    index: null,
    blockers: [],
    canAddDocuments: true,
    canActivate: false,
    canDiscard: true,
    ruleSetCount: 0,
  };
  const parent = {
    id: "11111111-1111-4111-8111-111111111111",
    slug: "example-records-guide",
    name: "Example Records Guide",
  };

  it("legalSourceVersionDetailSchema has no source key", () => {
    expect(Object.keys(legalSourceVersionDetailSchema.shape)).not.toContain(
      "source",
    );
    expect(legalSourceVersionDetailSchema.parse(detail)).toEqual(detail);
    expect(
      legalSourceVersionDetailSchema.safeParse({ ...detail, source: parent })
        .success,
    ).toBe(false);
  });

  it("activeLegalLibrarySchema has no sourceName", () => {
    const library = {
      versionId: "version-1",
      version: "legal-library.v1",
      activatedAt: null,
      documents: [],
    };
    expect(Object.keys(activeLegalLibrarySchema.shape)).not.toContain(
      "sourceName",
    );
    expect(activeLegalLibrarySchema.parse(library)).toEqual(library);
    expect(
      activeLegalLibrarySchema.safeParse({
        ...library,
        sourceName: parent.name,
      }).success,
    ).toBe(false);
  });

  it("exports no source-level request, view, deletion or slug contract", () => {
    for (const removed of [
      "createLegalSourceRequestSchema",
      "updateLegalSourceRequestSchema",
      "legalSourceSummarySchema",
      "legalSourceListSchema",
      "legalSourceDetailSchema",
      "deleteLegalSourceRequestSchema",
      "deleteLegalSourceResponseSchema",
      "legalSourceDeletionImpactResponseSchema",
      "legalSourceDeletionVersionImpactSchema",
      "legalSourceDeletedEventSchema",
      "LEGAL_SOURCE_DELETION_REASON_CODES",
      "LEGAL_SOURCE_DELETION_BLOCKERS",
      "LEGAL_SOURCE_DELETION_ERROR_CODES",
      "LEGAL_SOURCE_EVENT_SCHEMA_VERSIONS",
    ]) {
      expect(Object.keys(legalSourceContracts)).not.toContain(removed);
    }
    expect(Object.keys(LEGAL_SOURCE_MANAGEMENT_ERROR_CODES)).not.toContain(
      "slugTaken",
    );
    expect(Object.values(LEGAL_SOURCE_MANAGEMENT_ERROR_CODES)).not.toContain(
      "LEGAL_SOURCE_SLUG_TAKEN",
    );
  });
});
