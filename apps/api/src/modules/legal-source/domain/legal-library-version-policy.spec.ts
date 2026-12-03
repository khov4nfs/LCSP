import { describe, expect, it } from "@jest/globals";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
import {
  chooseDefaultBaseVersionId,
  nextLibraryVersionLabel,
} from "./legal-library-version-policy.js";

const { draft, active, superseded, invalid } = LEGAL_SOURCE_LIFECYCLE_STATUSES;

describe("chooseDefaultBaseVersionId", () => {
  it("ACTIVE wins over a newer SUPERSEDED", () => {
    expect(
      chooseDefaultBaseVersionId([
        { id: "active", status: active, createdAt: new Date("2026-01-01") },
        { id: "newer", status: superseded, createdAt: new Date("2026-02-01") },
      ]),
    ).toBe("active");
  });

  it("without ACTIVE picks the newest SUPERSEDED", () => {
    expect(
      chooseDefaultBaseVersionId([
        { id: "old", status: superseded, createdAt: new Date("2026-01-01") },
        { id: "new", status: superseded, createdAt: new Date("2026-03-01") },
        { id: "draft", status: draft, createdAt: new Date("2026-04-01") },
      ]),
    ).toBe("new");
  });

  it("only DRAFT or INVALID returns null", () => {
    expect(
      chooseDefaultBaseVersionId([
        { id: "d", status: draft, createdAt: new Date("2026-01-01") },
        { id: "i", status: invalid, createdAt: new Date("2026-02-01") },
      ]),
    ).toBeNull();
  });

  it("empty returns null", () => {
    expect(chooseDefaultBaseVersionId([])).toBeNull();
  });

  it("result is independent of input order", () => {
    const versions = [
      { id: "a", status: superseded, createdAt: new Date("2026-01-01") },
      { id: "b", status: superseded, createdAt: new Date("2026-02-01") },
      { id: "c", status: invalid, createdAt: new Date("2026-03-01") },
    ];
    expect(chooseDefaultBaseVersionId(versions)).toBe("b");
    expect(chooseDefaultBaseVersionId([...versions].reverse())).toBe("b");
  });
});

describe("nextLibraryVersionLabel", () => {
  it("label is legal-library.v<start> when free", () => {
    expect(nextLibraryVersionLabel(3, () => false)).toBe("legal-library.v3");
  });

  it("label skips taken ordinals", () => {
    const taken = new Set(["legal-library.v3", "legal-library.v4"]);
    expect(nextLibraryVersionLabel(3, (label) => taken.has(label))).toBe(
      "legal-library.v5",
    );
  });
});
