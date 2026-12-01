import { describe, expect, it } from "@jest/globals";
import { legalIntentForDisplay } from "./legal-intent-display.js";

const ID = "src-f2ef4647:no-fraud-gambling-prohibited-goods";

describe("legalIntentForDisplay", () => {
  it("removes a derived requirement-ID prefix", () => {
    expect(legalIntentForDisplay(`${ID}: Cấm lừa đảo`, [ID])).toBe(
      "Cấm lừa đảo",
    );
  });

  it("joins several derived propositions in order", () => {
    expect(
      legalIntentForDisplay("LR-1: Keep records\nLR-2: Notify users", [
        "LR-1",
        "LR-2",
      ]),
    ).toBe("Keep records; Notify users");
  });

  it("leaves authored text that merely contains a colon untouched", () => {
    expect(legalIntentForDisplay("Records: must be retained.", ["LR-1"])).toBe(
      "Records: must be retained.",
    );
  });

  it("keeps the line breaks of authored multi-line text when nothing is stripped", () => {
    expect(legalIntentForDisplay("First duty.\nSecond duty.", ["LR-1"])).toBe(
      "First duty.\nSecond duty.",
    );
  });

  it("strips only the lines that carry a known prefix and keeps the others", () => {
    expect(
      legalIntentForDisplay("LR-1: Keep records\nAlso retain logs", ["LR-1"]),
    ).toBe("Keep records; Also retain logs");
  });

  it("does not strip an unknown prefix", () => {
    expect(legalIntentForDisplay("LR-9: Keep records", ["LR-1"])).toBe(
      "LR-9: Keep records",
    );
  });

  it("prefers the longest matching identifier", () => {
    expect(
      legalIntentForDisplay("LR-1: x: Keep records", ["LR-1", "LR-1: x"]),
    ).toBe("Keep records");
  });

  it("drops empty propositions and handles empty input", () => {
    expect(
      legalIntentForDisplay("LR-1: \nLR-2: Notify", ["LR-1", "LR-2"]),
    ).toBe("Notify");
    expect(legalIntentForDisplay("", ["LR-1"])).toBe("");
  });

  it("returns the original text when cleaning would leave nothing", () => {
    const allEmpty = "LR-1: " + "\n" + "LR-2: ";
    expect(legalIntentForDisplay(allEmpty, ["LR-1", "LR-2"])).toBe(allEmpty);
    expect(legalIntentForDisplay("   ", ["LR-1"])).toBe("   ");
  });
});
