import { describe, expect, it } from "@jest/globals";
import { relationMatchKey } from "./legal-relation-match-key.js";

const base = {
  kind: "REPEALS",
  granularity: null as string | null,
  fromDocumentNumber: "134/2025/QH15",
  fromLocator: "/chapter/viii/article/33",
  evidenceSha256: "e1",
  toDocumentNumber: "71/2025/QH15",
  toLocator: "/chapter/iv",
};

describe("relationMatchKey", () => {
  it("is deterministic for identical parts", () => {
    expect(relationMatchKey(base)).toBe(relationMatchKey({ ...base }));
  });

  it("differs when the target locator differs", () => {
    expect(relationMatchKey(base)).not.toBe(
      relationMatchKey({ ...base, toLocator: "/chapter/v" }),
    );
  });

  it("differs when the kind differs, so a decision never confirms a stronger kind", () => {
    expect(relationMatchKey(base)).not.toBe(
      relationMatchKey({ ...base, kind: "AMENDS", granularity: "PHRASE" }),
    );
  });

  it("differs when only the granularity differs", () => {
    expect(
      relationMatchKey({ ...base, kind: "AMENDS", granularity: "PHRASE" }),
    ).not.toBe(
      relationMatchKey({ ...base, kind: "AMENDS", granularity: "PROVISION" }),
    );
  });

  it("differs when the evidence differs", () => {
    expect(relationMatchKey(base)).not.toBe(
      relationMatchKey({ ...base, evidenceSha256: "e2" }),
    );
  });

  it("does not collide when parts are shifted across fields", () => {
    expect(
      relationMatchKey({ ...base, fromLocator: "a", evidenceSha256: "b" }),
    ).not.toBe(
      relationMatchKey({ ...base, fromLocator: "ab", evidenceSha256: "" }),
    );
  });

  it("accepts an unresolved target", () => {
    expect(
      relationMatchKey({ ...base, toDocumentNumber: null, toLocator: null }),
    ).toMatch(/^[a-f0-9]{64}$/);
  });
});
