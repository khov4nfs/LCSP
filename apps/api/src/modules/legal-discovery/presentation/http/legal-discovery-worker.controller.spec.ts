import { RequestMethod } from "@nestjs/common";
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants.js";
import { describe, expect, it, jest } from "@jest/globals";
import {
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";

import { WorkerApiKeyGuard } from "../../../../platform/rbac/guards/worker-api-key.guard.js";
import type { LegalDiscoveryIngestionService } from "../../application/services/legal-discovery-ingestion.service.js";
import type { LegalDocumentObservationService } from "../../application/services/legal-document-observation.service.js";
import { LegalDiscoveryWorkerController } from "./legal-discovery-worker.controller.js";

const route = (name: string) =>
  Object.getOwnPropertyDescriptor(
    LegalDiscoveryWorkerController.prototype,
    name,
  )?.value as object;
const req = { correlationId: "corr-1" } as never;

type AsyncFn = (...args: unknown[]) => Promise<unknown>;

function build() {
  const ingestion = {
    getJobState: jest.fn<AsyncFn>().mockResolvedValue({ cursor: "2026-12-01" }),
    recordPage: jest
      .fn<AsyncFn>()
      .mockResolvedValue({ created: 1, merged: 0, skipped: 0 }),
    recordFailure: jest.fn<AsyncFn>().mockResolvedValue(undefined),
    recordSuccess: jest.fn<AsyncFn>().mockResolvedValue(undefined),
    listLibraryDocumentsForCheck: jest
      .fn<AsyncFn>()
      .mockResolvedValue({ items: [] }),
  };
  const observations = {
    record: jest.fn<AsyncFn>().mockResolvedValue({ alertCreated: true }),
  };
  const controller = new LegalDiscoveryWorkerController(
    ingestion as unknown as LegalDiscoveryIngestionService,
    observations as unknown as LegalDocumentObservationService,
  );
  return { controller, ingestion, observations };
}

describe("LegalDiscoveryWorkerController", () => {
  it("is mounted under internal/legal-discovery behind the worker API key guard", () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, LegalDiscoveryWorkerController),
    ).toBe("internal/legal-discovery");
    expect(
      Reflect.getMetadata(GUARDS_METADATA, LegalDiscoveryWorkerController),
    ).toContain(WorkerApiKeyGuard);
  });

  it("exposes exactly the routes the worker client calls", () => {
    const routes = Object.getOwnPropertyNames(
      LegalDiscoveryWorkerController.prototype,
    )
      .filter((name) => name !== "constructor")
      .map((name) => [
        Reflect.getMetadata(METHOD_METADATA, route(name)) as RequestMethod,
        Reflect.getMetadata(PATH_METADATA, route(name)) as string,
      ]);
    expect(routes).toEqual(
      expect.arrayContaining([
        [RequestMethod.GET, "job-state"],
        [RequestMethod.POST, "pages"],
        [RequestMethod.POST, "failures"],
        [RequestMethod.POST, "successes"],
        [RequestMethod.GET, "library-documents"],
        [RequestMethod.POST, "observations"],
      ]),
    );
    expect(routes).toHaveLength(6);
  });

  it("returns the job state in the success envelope", async () => {
    const { controller, ingestion } = build();
    const result = await controller.jobState({
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
    });
    expect(result).toEqual({ ok: true, data: { cursor: "2026-12-01" } });
    expect(ingestion.getJobState).toHaveBeenCalledWith("CONG_BAO", "DISCOVER");
  });

  it("records a page with the request correlation id and returns the counts", async () => {
    const { controller, ingestion } = build();
    const body = {
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
      candidates: [],
      nextCursor: "2026-12-01",
      finished: false,
    };
    expect(await controller.page(body, req)).toEqual({
      ok: true,
      data: { created: 1, merged: 0, skipped: 0 },
    });
    expect(ingestion.recordPage).toHaveBeenCalledWith({
      ...body,
      correlationId: "corr-1",
    });
  });

  it("records a failure and acknowledges with an empty object", async () => {
    const { controller, ingestion } = build();
    const body = {
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
      failureCode: "SOURCE_UNAVAILABLE",
    };
    expect(await controller.failure(body)).toEqual({ ok: true, data: {} });
    expect(ingestion.recordFailure).toHaveBeenCalledWith(body);
  });

  it("records a success and acknowledges with an empty object", async () => {
    const { controller, ingestion } = build();
    const body = {
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
    };
    expect(await controller.success(body)).toEqual({ ok: true, data: {} });
    expect(ingestion.recordSuccess).toHaveBeenCalledWith(body);
  });

  it("lists library documents for the requested source", async () => {
    const { controller, ingestion } = build();
    expect(
      await controller.libraryDocuments({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
      }),
    ).toEqual({
      ok: true,
      data: { items: [] },
    });
    expect(ingestion.listLibraryDocumentsForCheck).toHaveBeenCalledWith("VBPL");
  });

  it("records an observation with the request correlation id", async () => {
    const { controller, observations } = build();
    const body = {
      documentId: "doc",
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      effectStatus: "Còn hiệu lực",
      contentSha256: `sha256:${"a".repeat(64)}`,
    };
    expect(await controller.observation(body, req)).toEqual({
      ok: true,
      data: { alertCreated: true },
    });
    expect(observations.record).toHaveBeenCalledWith({
      ...body,
      correlationId: "corr-1",
    });
  });
});
