import { describe, expect, it, jest } from "@jest/globals";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_REFERENCE_REASON as REASON,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_RELATION_KINDS as K } from "@lcsp/contracts/legal-source";

import { toPrismaCandidateStatus } from "../../infrastructure/discovery-status.mapper.js";
import { LegalDiscoveryReferenceService } from "./legal-discovery-reference.service.js";

type Relation = { kind: string; targetText: string };
type Candidate = {
  id: string;
  candidateKey: string;
  status: ReturnType<typeof toPrismaCandidateStatus>;
  matchedReasons: string[];
};

function build(input: {
  relations: Relation[];
  candidates: Candidate[];
  library?: Array<{ title: string; documentId: string; sourceUrl: string }>;
}) {
  const updates: Array<{ id: string; data: Record<string, unknown> }> = [];
  const prisma = {
    legalDocumentMaterialization: {
      findMany: jest.fn(async () => [
        { id: "m-new", legalSourceVersionId: "v1" },
        { id: "m-old", legalSourceVersionId: "v1" },
      ]),
    },
    legalDocumentRelation: { findMany: jest.fn(async () => input.relations) },
    legalSourceDocument: { findMany: jest.fn(async () => input.library ?? []) },
    legalDiscoveryCandidate: {
      findMany: jest.fn(async () => input.candidates),
      updateMany: jest.fn(
        async (args: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          updates.push({ id: args.where.id, data: args.data });
          return { count: 1 };
        },
      ),
    },
  };
  const audit = { write: jest.fn(async () => undefined) };
  const service = new LegalDiscoveryReferenceService(
    prisma as never,
    audit as never,
  );
  return { service, prisma, audit, updates };
}

const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  id: "c1",
  candidateKey: "134-2025-ND-CP",
  status: toPrismaCandidateStatus(STATUS.filteredOut),
  matchedReasons: [],
  ...over,
});
const amends = { kind: K.AMENDS, targetText: "Nghị định số 134/2025/NĐ-CP" };

describe("LegalDiscoveryReferenceService", () => {
  it("brings a filtered-out candidate into review when a library document amends it", async () => {
    const { service, updates, audit } = build({
      relations: [amends],
      candidates: [candidate()],
    });

    const result = await service.surfaceReferencedCandidates("corr-1");

    expect(updates).toEqual([
      {
        id: "c1",
        data: {
          status: toPrismaCandidateStatus(STATUS.pendingReview),
          matchedReasons: [REASON],
        },
      },
    ]);
    expect(result).toMatchObject({ promoted: 1, annotated: 0, missing: [] });
    expect(audit.write).toHaveBeenCalledTimes(1);
  });

  it("only labels a candidate that is already waiting for review", async () => {
    const { service, updates } = build({
      relations: [amends],
      candidates: [
        candidate({ status: toPrismaCandidateStatus(STATUS.pendingReview) }),
      ],
    });

    const result = await service.surfaceReferencedCandidates("corr-1");

    expect(updates[0].data).toEqual({ matchedReasons: [REASON] });
    expect(result).toMatchObject({ promoted: 0, annotated: 1 });
  });

  it("does not promote a filtered-out candidate that is only cited", async () => {
    const { service, updates } = build({
      relations: [{ kind: K.CITES, targetText: "Nghị định số 134/2025/NĐ-CP" }],
      candidates: [candidate()],
    });

    const result = await service.surfaceReferencedCandidates("corr-1");

    expect(updates).toEqual([]);
    expect(result).toMatchObject({ promoted: 0, annotated: 0 });
  });

  it("ignores a legal basis reference entirely", async () => {
    const { service, updates, prisma } = build({
      relations: [
        { kind: K.LEGAL_BASIS, targetText: "Nghị định số 134/2025/NĐ-CP" },
      ],
      candidates: [candidate()],
    });

    await service.surfaceReferencedCandidates("corr-1");

    expect(updates).toEqual([]);
    expect(prisma.legalDiscoveryCandidate.findMany).not.toHaveBeenCalled();
  });

  it("never reopens a dismissed, imported or failed candidate", async () => {
    for (const status of [
      STATUS.dismissed,
      STATUS.imported,
      STATUS.importFailed,
      STATUS.approved,
    ]) {
      const { service, updates } = build({
        relations: [amends],
        candidates: [candidate({ status: toPrismaCandidateStatus(status) })],
      });

      await service.surfaceReferencedCandidates("corr-1");

      expect(updates).toEqual([]);
    }
  });

  it("does not touch a law the library already holds", async () => {
    const { service, updates } = build({
      relations: [amends],
      candidates: [candidate()],
      library: [
        {
          title: "Nghị định số 134/2025/NĐ-CP về dữ liệu",
          documentId: "nd-134",
          sourceUrl: "https://x/1",
        },
      ],
    });

    await service.surfaceReferencedCandidates("corr-1");

    expect(updates).toEqual([]);
  });

  it("is a no-op when the label is already present", async () => {
    const { service, updates } = build({
      relations: [amends],
      candidates: [
        candidate({
          status: toPrismaCandidateStatus(STATUS.pendingReview),
          matchedReasons: [REASON],
        }),
      ],
    });

    const result = await service.surfaceReferencedCandidates("corr-1");

    expect(updates).toEqual([]);
    expect(result.annotated).toBe(0);
  });

  it("reports a cited law discovery has not found", async () => {
    const { service } = build({ relations: [amends], candidates: [] });

    const result = await service.surfaceReferencedCandidates("corr-1");

    expect(result.missing).toEqual(["134-2025-ND-CP"]);
  });
});
