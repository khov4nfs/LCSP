import { describe, expect, it, jest } from "@jest/globals";
import { LEGAL_EFFECTIVE_PROVISION_ISSUES as ISSUE } from "@lcsp/contracts/legal-source";

import { provisionKey } from "../../domain/carry-forward-classification.js";
import {
  readDraftProvisionWording,
  readEffectiveProvisionWording,
  readProvisionKeys,
} from "./carry-forward-source-reader.js";
import { legalTextFingerprints } from "./portable-import-resolution.js";

const SOURCE = "source-draft";
const fingerprints = (text: string) => [...legalTextFingerprints(text)];

function chunkTx(
  chunks: Array<{
    id: string;
    documentId: string;
    locator: string;
    content: string;
  }>,
) {
  const findMany = jest.fn(() => Promise.resolve(chunks));
  return {
    tx: { legalDocumentChunk: { findMany } } as never,
    findMany,
  };
}

describe("readDraftProvisionWording", () => {
  it("fingerprints the wording of each wanted provision and remembers which chunk carries it", async () => {
    const { tx } = chunkTx([
      { id: "c1", documentId: "doc", locator: "art-1", content: "Điều 1." },
      // Fetched because its locator was wanted for another document, but this pair was not asked for.
      { id: "c2", documentId: "other", locator: "art-1", content: "Khác." },
    ]);
    const result = await readDraftProvisionWording(tx, SOURCE, [
      { documentId: "doc", locator: "art-1" },
    ]);
    expect(result.wording).toEqual(
      new Map([
        [
          provisionKey("doc", "art-1"),
          { fingerprints: fingerprints("Điều 1.") },
        ],
      ]),
    );
    expect(result.keyByChunkId).toEqual(
      new Map([["c1", provisionKey("doc", "art-1")]]),
    );
  });

  it("leaves out a provision that appears more than once, so it is never proven unchanged", async () => {
    const { tx } = chunkTx([
      { id: "c1", documentId: "doc", locator: "art-1", content: "Một." },
      { id: "c2", documentId: "doc", locator: "art-1", content: "Hai." },
      { id: "c3", documentId: "doc", locator: "art-1", content: "Ba." },
    ]);
    const result = await readDraftProvisionWording(tx, SOURCE, [
      { documentId: "doc", locator: "art-1" },
    ]);
    expect(result.wording.size).toBe(0);
  });

  it("reads nothing when no provision is wanted", async () => {
    const { tx, findMany } = chunkTx([]);
    const result = await readDraftProvisionWording(tx, SOURCE, []);
    expect(result.wording.size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe("readEffectiveProvisionWording", () => {
  const key = provisionKey("doc", "art-1");
  const removedKey = provisionKey("doc", "art-2");
  const keyByChunkId = new Map([
    ["c1", key],
    ["c2", removedKey],
  ]);
  const now = new Date("2026-12-10T00:00:00Z");

  function setup(
    provisions: Array<{ nodeId: string; effectiveContent: string | null }>,
    materialization: { id: string } | null = { id: "m1" },
    issues: Array<{
      relationId: string;
      targetNodeId: string;
      issue: (typeof ISSUE)[keyof typeof ISSUE];
    }> = [],
  ) {
    const resolve = jest.fn<
      (
        tx: unknown,
        input: unknown,
      ) => Promise<{
        provisions: typeof provisions;
        issues: typeof issues;
      }>
    >(() => Promise.resolve({ provisions, issues }));
    const tx = {
      legalDocumentMaterialization: {
        findFirst: jest.fn(() => Promise.resolve(materialization)),
      },
      legalDocumentChunkNode: {
        findMany: jest.fn(() =>
          Promise.resolve([
            { chunkId: "c1", legalDocumentNodeId: "n1" },
            { chunkId: "c2", legalDocumentNodeId: "n2" },
          ]),
        ),
      },
      legalDocumentNode: {
        findMany: jest.fn(() =>
          Promise.resolve([
            { nodeId: "n1", parentNodeId: "article" },
            { nodeId: "n2", parentNodeId: null },
            { nodeId: "article", parentNodeId: "chapter" },
            { nodeId: "chapter", parentNodeId: null },
          ]),
        ),
      },
    } as never;
    return { tx, service: { resolve } as never, resolve };
  }

  it("fingerprints the wording in force for provisions an amendment changed, and an empty list for a removed one", async () => {
    const { tx, service, resolve } = setup([
      { nodeId: "n1", effectiveContent: "Điều 1 đã sửa." },
      { nodeId: "n2", effectiveContent: null },
    ]);
    const effective = await readEffectiveProvisionWording(
      tx,
      service,
      SOURCE,
      keyByChunkId,
      now,
    );
    expect(effective).toEqual({
      effective: new Map([
        [key, fingerprints("Điều 1 đã sửa.")],
        [removedKey, []],
      ]),
      unresolved: new Set(),
    });
    expect(resolve).toHaveBeenCalledWith(tx, {
      legalSourceVersionId: SOURCE,
      materializationId: "m1",
      evaluatedAt: now,
    });
  });

  it.each([
    ["n1", ISSUE.NOT_CONFIRMED, [key]],
    ["chapter", ISSUE.NOT_CONFIRMED, [key]],
    ["n1", ISSUE.NOT_YET_EFFECTIVE, []],
    ["unrelated", ISSUE.NOT_CONFIRMED, []],
  ] as const)(
    "scopes an effect issue on %s (%s) to its citations",
    async (targetNodeId, issue, unresolved) => {
      const { tx, service } = setup([], { id: "m1" }, [
        { relationId: "relation", targetNodeId, issue },
      ]);
      await expect(
        readEffectiveProvisionWording(tx, service, SOURCE, keyByChunkId, now),
      ).resolves.toEqual({
        effective: new Map(),
        unresolved: new Set(unresolved),
      });
    },
  );

  it("reports nothing when no amendment changes a provision", async () => {
    const { tx, service } = setup([]);
    expect(
      await readEffectiveProvisionWording(
        tx,
        service,
        SOURCE,
        keyByChunkId,
        now,
      ),
    ).toEqual({ effective: new Map(), unresolved: new Set() });
  });

  it("reports nothing, without resolving, when the source has no document graph", async () => {
    const { tx, service, resolve } = setup([], null);
    expect(
      await readEffectiveProvisionWording(
        tx,
        service,
        SOURCE,
        keyByChunkId,
        now,
      ),
    ).toEqual({ effective: new Map(), unresolved: new Set() });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("reports nothing when no effective-provision service is available", async () => {
    const { tx } = setup([]);
    expect(
      await readEffectiveProvisionWording(
        tx,
        undefined,
        SOURCE,
        keyByChunkId,
        now,
      ),
    ).toEqual({ effective: new Map(), unresolved: new Set() });
  });
});

describe("readProvisionKeys", () => {
  it("returns one key per chunk of the source", async () => {
    const findMany = jest.fn(() =>
      Promise.resolve([
        { documentId: "doc", locator: "art-1" },
        { documentId: "doc", locator: "art-2" },
      ]),
    );
    const keys = await readProvisionKeys(
      { legalDocumentChunk: { findMany } } as never,
      SOURCE,
    );
    expect(keys).toEqual([
      provisionKey("doc", "art-1"),
      provisionKey("doc", "art-2"),
    ]);
  });
});
