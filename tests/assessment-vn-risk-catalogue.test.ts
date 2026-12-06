import assert from "node:assert/strict";
import test from "node:test";
import {
  VN_HIGH_RISK_CATALOGUE,
  VN_HIGH_RISK_CATALOGUE_SOURCE,
  VN_RISK_PREDICATE_FINDINGS as F,
  deriveVnHighRiskListMembership,
} from "@lcsp/contracts/assessment-report";

const pin = VN_HIGH_RISK_CATALOGUE_SOURCE.originalSha256;
const refuted = VN_HIGH_RISK_CATALOGUE.map((row) => ({ rowId: row.id, finding: F.REFUTED }));

test("LCSP-437 exact Gazette catalogue inventory", () => {
  assert.equal(VN_HIGH_RISK_CATALOGUE.length, 46);
  assert.equal(new Set(VN_HIGH_RISK_CATALOGUE.map((r) => r.id)).size, 46);
  assert.deepEqual(["I","II","III","IV","V","VI"].map((s) => VN_HIGH_RISK_CATALOGUE.filter((r) => r.id.startsWith(s + ".")).length), [3,7,2,2,1,31]);
  assert.deepEqual(VN_HIGH_RISK_CATALOGUE.filter((r) => r.conformityArticle13Point === "a").map((r) => r.id), ["II.4","II.5","II.6","II.7","III.2","V.1"]);
});

for (const row of VN_HIGH_RISK_CATALOGUE) {
  test("LCSP-437 catalogue row " + row.id + " positive and incomplete-negative controls", () => {
    assert.equal(deriveVnHighRiskListMembership(pin, [{rowId: row.id, finding: F.ESTABLISHED}]), F.ESTABLISHED);
    assert.equal(deriveVnHighRiskListMembership(pin, refuted.filter((r) => r.rowId !== row.id)), F.UNKNOWN);
    assert.equal(deriveVnHighRiskListMembership(pin, refuted.map((r) => r.rowId === row.id ? {...r, finding: F.UNKNOWN} : r)), F.UNKNOWN);
  });
}
test("LCSP-437 no high-risk membership requires all rows refuted and correct source", () => {
  assert.equal(deriveVnHighRiskListMembership(pin, refuted), F.REFUTED);
  assert.equal(deriveVnHighRiskListMembership("0".repeat(64), refuted), F.UNKNOWN);
  assert.equal(deriveVnHighRiskListMembership(pin, [...refuted, refuted[0]]), F.UNKNOWN);
});
