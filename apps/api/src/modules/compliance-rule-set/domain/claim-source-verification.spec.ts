import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_EFFECT_KINDS as K,
  LEGAL_EFFECT_TARGET_SCOPES as S,
} from "@lcsp/contracts/compliance-rule-set";
import {
  fixtureLegalSource,
  validPacket,
} from "../../../../test/support/compliance-rule-set-fixtures.js";
import { verifyClaimSources } from "./claim-source-verification.js";

describe("independent pinned claim-source verification", () => {
  const fixture = () => {
    const source = fixtureLegalSource().documentGraph!;
    const graph = validPacket().semanticGraph!;
    const rows = source.nodes.map((node) => ({
      ...node,
      materializationId: source.materializationId,
      _count: {
        children: source.nodes.filter(
          (child) => child.parentNodeId === node.nodeId,
        ).length,
      },
      retrievalUnits: source.retrievalUnits
        .filter((unit) => unit.legalDocumentNodeId === node.nodeId)
        .map((unit) => ({
          ...unit,
          materializationId: source.materializationId,
          legalSourceVersionId: source.legalSourceVersionId,
        })),
    }));
    const claim = graph.claims.find(
      (entry) =>
        entry.state === "RELEVANT" &&
        entry.sourceNodeIds.every(
          (id) =>
            rows.find((node) => node.nodeId === id)?.retrievalUnits.length,
        ),
    )!;
    const id = claim.sourceNodeIds[0];
    return { graph, rows, claim, id };
  };

  it("recomputes node identity, exact span and legal status without chunk citations", () => {
    const { graph, rows, claim } = fixture();
    const receipt = verifyClaimSources("rules", graph, rows);
    const row = receipt.claims.find(
      (entry) => entry.claimId === claim.claimId,
    )!;
    expect(row.issues).toEqual([]);
    expect(row.spanVerified).toBe(true);
    expect(row.nodes.map((node) => node.nodeId).sort()).toEqual(
      [...claim.sourceNodeIds].sort(),
    );
    expect(
      row.nodes.every(
        (node) =>
          node.effectiveStatus === "EFFECTIVE" &&
          node.contentSha256.length === 64 &&
          node.rawContentVerification === "RAW_WINDOWS_VERIFIED",
      ),
    ).toBe(true);
  });

  it.each([
    "changed-content",
    "foreign-materialization",
    "missing-node",
    "changed-span",
  ])("rejects %s", (mode) => {
    const { graph, rows, claim, id } = fixture();
    const node = rows.find((entry) => entry.nodeId === id)!;
    if (mode === "changed-content") node.content += " changed";
    if (mode === "foreign-materialization") node.materializationId = "foreign";
    if (mode === "missing-node") rows.splice(rows.indexOf(node), 1);
    if (mode === "changed-span")
      claim.sourceSupport![0].contentSha256 = "0".repeat(64);
    const row = verifyClaimSources("rules", graph, rows).claims.find(
      (entry) => entry.claimId === claim.claimId,
    )!;
    expect(row.issues.length).toBeGreaterThan(0);
    expect(row.spanVerified).toBe(false);
  });

  it.each(["whitespace-outside-span", "missing-window", "window-hash"])(
    "checks complete raw node text: %s",
    (mode) => {
      const { graph, rows, claim, id } = fixture();
      const node = rows.find((entry) => entry.nodeId === id)!;
      // NFC + collapsed-whitespace identity is unchanged by this edit, but
      // the persisted contiguous retrieval-window coverage is no longer exact.
      if (mode === "whitespace-outside-span") node.content += " ";
      if (mode === "missing-window") node.retrievalUnits = [];
      if (mode === "window-hash")
        node.retrievalUnits[0].contentSha256 = "0".repeat(64);
      const row = verifyClaimSources("rules", graph, rows).claims.find(
        (entry) => entry.claimId === claim.claimId,
      )!;
      expect(row.issues).toContain(
        mode === "missing-window"
          ? "SOURCE_NODE_RAW_WINDOWS_MISSING"
          : "SOURCE_NODE_RAW_WINDOWS_MISMATCH",
      );
    },
  );

  it.each(["UNKNOWN", "REPEALED", "FUTURE"] as const)(
    "does not treat %s source status as effective",
    (status) => {
      const { graph, rows, claim, id } = fixture();
      rows.find((node) => node.nodeId === id)!.legalEffectStatus = status;
      const row = verifyClaimSources("rules", graph, rows).claims.find(
        (entry) => entry.claimId === claim.claimId,
      )!;
      expect(row.issues).toContain("CLAIM_SOURCE_NOT_EFFECTIVE:" + status);
    },
  );

  it("requires recorded status provenance even with a correct hash", () => {
    const { graph, rows, claim, id } = fixture();
    rows.find((node) => node.nodeId === id)!.legalStatusSourceRefs = [];
    expect(
      verifyClaimSources("rules", graph, rows).claims.find(
        (entry) => entry.claimId === claim.claimId,
      )!.issues,
    ).toContain("SOURCE_STATUS_PROVENANCE_MISSING");
  });

  it("recomputes dated repeal and refuses unverified effect inputs", () => {
    const { graph, rows, claim, id } = fixture();
    graph.targetDate = "2026-12-11";
    const other = graph.claims.find(
      (entry) =>
        entry.state === "RELEVANT" && !entry.sourceNodeIds.includes(id),
    )!;
    const effect = {
      ...other,
      claimId: "repeal",
      semanticFrame: {
        ...other.semanticFrame!,
        legalEffect: {
          kind: K.REPEALS,
          targets: [{ nodeId: id, scope: S.EXACT }],
          unresolvedTargets: [],
          effectiveFrom: "2026-01-01",
          effectiveUntil: null,
          conditions: null,
        },
      },
    };
    graph.claims.push(effect);
    delete graph.targetDate;
    expect(verifyClaimSources("rules", graph, rows).effectIssues).toContain(
      "LEGAL_EFFECT_TARGET_DATE_UNAVAILABLE",
    );
    graph.targetDate = "2026-12-11";
    const receipt = verifyClaimSources("rules", graph, rows);
    expect(
      receipt.claims.find((entry) => entry.claimId === claim.claimId)!.issues,
    ).toContain("CLAIM_SOURCE_NOT_EFFECTIVE:REPEALED");
    effect.sourceSupport = [
      { ...effect.sourceSupport![0], contentSha256: "0".repeat(64) },
    ];
    expect(verifyClaimSources("rules", graph, rows).effectIssues).toContain(
      "UNVERIFIED_LEGAL_EFFECT_CLAIM:repeal",
    );
  });
});
