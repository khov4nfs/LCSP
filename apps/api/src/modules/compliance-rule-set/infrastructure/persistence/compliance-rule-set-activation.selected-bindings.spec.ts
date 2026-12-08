import { describe, expect, it, jest } from "@jest/globals";
import { ComplianceRuleSetActivation } from "./compliance-rule-set-activation.service.js";

type Call = { model: string; method: string; args: unknown };

/** Records every `tx.<model>.<method>(args)` call; reads return empty lists. */
function recordingTx() {
  const calls: Call[] = [];
  const tx = new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) =>
              jest.fn((args: unknown) => {
                calls.push({ model, method, args });
                return Promise.resolve(
                  method.startsWith("find") ? [] : { count: 0 },
                );
              }),
          },
        ),
    },
  );
  return { tx, calls };
}

function context(withGraph: boolean) {
  return {
    packet: {
      ...(withGraph ? { semanticGraph: { claims: [], edges: [] } } : {}),
      legalRequirements: [
        {
          legalRequirementId: "REQ-1",
          applicabilityMode: "ALWAYS",
          title: "t",
          proposition: "p",
          operativePropositions: [],
          semanticContext: [],
          applicabilityConditions: [],
          applicabilityLogic: null,
          qualifiers: [],
          exceptions: [],
          nonRepositoryDuty: null,
          coverage: { state: "ASSESSABLE", nonAssessableReason: null },
          sourceRefs: [],
          claimBindings: [{ claimId: "claim-1", role: "OPERATIVE", index: 0 }],
        },
      ],
      assessmentRules: [],
      contextRelations: [],
    },
    resolved: new Map(),
    legalSource: { id: "source-1", version: "v1" },
  };
}

describe("ComplianceRuleSetActivation.writeChildren claim bindings", () => {
  const run = async (withGraph: boolean) => {
    const service = new ComplianceRuleSetActivation({} as never, {} as never);
    const { tx, calls } = recordingTx();
    // writeChildren is private; selected-result publication calls it with requireSemanticGraph=false.
    await (
      service as unknown as {
        writeChildren: (...args: unknown[]) => Promise<void>;
      }
    ).writeChildren(tx, "rule-set-1", context(withGraph), false);
    return calls.filter(
      (call) =>
        call.model === "legalRequirementClaimBinding" &&
        call.method === "createMany",
    );
  };

  it("does not write claim bindings when the packet has no semantic graph (selected-result publication)", async () => {
    // Bindings reference LegalSemanticClaim rows that are never created without a graph (FK violation).
    expect(await run(false)).toHaveLength(0);
  });
});
