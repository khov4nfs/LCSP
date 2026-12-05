import { composeProvisionText } from "./relation-provision-text.js";

describe("composeProvisionText", () => {
  it("returns the clause with all nested points in source order", () => {
    const nodes = [
      { nodeId: "cl", parentNodeId: "art", ordinal: 1, content: "2. Gồm:" },
      { nodeId: "b", parentNodeId: "cl", ordinal: 2, content: "b) hai;" },
      { nodeId: "a", parentNodeId: "cl", ordinal: 1, content: "a) một;" },
      { nodeId: "a1", parentNodeId: "a", ordinal: 1, content: "- chi tiết" },
      { nodeId: "other", parentNodeId: "art", ordinal: 2, content: "3. Khác" },
    ];
    expect(composeProvisionText("cl", nodes)).toBe(
      "2. Gồm:\na) một;\n- chi tiết\nb) hai;",
    );
  });

  it("keeps a leaf's own text", () => {
    expect(
      composeProvisionText("p", [
        { nodeId: "p", parentNodeId: "cl", ordinal: 1, content: " a) x " },
      ]),
    ).toBe("a) x");
  });
});
