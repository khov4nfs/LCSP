import { describe, expect, it } from "@jest/globals";
import { LEGAL_DISCOVERY_EFFECT_STATES as STATES } from "@lcsp/contracts/legal-discovery";

import { classifyEffectStatus } from "./effect-state.js";

describe("classifyEffectStatus", () => {
  it.each([
    ["Còn hiệu lực", STATES.inForce],
    ["còn hiệu lực", STATES.inForce],
    ["Hết hiệu lực một phần", STATES.partlyExpired],
    ["Chưa có hiệu lực", STATES.notYetInForce],
    ["Ngưng hiệu lực", STATES.suspended],
    ["Hết hiệu lực toàn bộ", STATES.expired],
    ["Không còn phù hợp", STATES.noLongerApplicable],
    ["EFFECTIVE", STATES.inForce],
    ["REPEALED", STATES.expired],
    ["FUTURE", STATES.notYetInForce],
  ])("maps %s to %s", (raw, expected) => {
    expect(classifyEffectStatus(raw)).toBe(expected);
  });

  it.each(["NOT_STATED", "UNKNOWN", "", "Tình trạng lạ"])(
    "returns null for %p because the effect is not stated or not recognised",
    (raw) => {
      expect(classifyEffectStatus(raw)).toBeNull();
    },
  );
});
