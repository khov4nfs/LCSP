import assert from "node:assert/strict";
import { test } from "node:test";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
} from "@lcsp/contracts/assessment-domain";
import {
  groupRulesByMainGroup,
  ruleSetGroupAnchorId,
  ruleSetGroupText,
} from "../src/features/admin/utils/rule-set-group-view.ts";

const rule = (assessmentRuleId: string, mainGroup?: string) =>
  ({ assessmentRuleId, ...(mainGroup ? { mainGroup } : {}) }) as never;

test("groups follow taxonomy order, not the order rules arrive in", () => {
  const buckets = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION),
    rule("r2", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    rule("r3", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION),
  ]);
  assert.deepEqual(
    buckets.map((bucket) => bucket.groupId),
    [
      RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
      RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION,
    ],
  );
});

test("rules keep their order inside a group", () => {
  const [bucket] = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
    rule("r2", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
    rule("r3", RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS),
  ]);
  assert.deepEqual(
    bucket.rules.map((r) => r.assessmentRuleId),
    ["r1", "r2", "r3"],
  );
});

test("rules without a valid group go last in one ungrouped bucket", () => {
  const buckets = groupRulesByMainGroup([
    rule("r1"),
    rule("r2", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    rule("r3", "ARCHITECTURE_SAFETY_BY_DESIGN"),
  ]);
  assert.equal(buckets.length, 2);
  assert.equal(buckets[0].groupId, RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE);
  assert.equal(buckets[1].groupId, null);
  assert.deepEqual(
    buckets[1].rules.map((r) => r.assessmentRuleId),
    ["r1", "r3"],
  );
});

test("empty groups are omitted and no rules give no buckets", () => {
  assert.deepEqual(groupRulesByMainGroup([]), []);
  const buckets = groupRulesByMainGroup([
    rule("r1", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
  ]);
  assert.equal(buckets.length, 1);
});

test("anchor ids and labels are stable and locale-aware", () => {
  assert.equal(
    ruleSetGroupAnchorId(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE),
    "rule-group-CONSENT_AND_NOTICE",
  );
  assert.equal(ruleSetGroupAnchorId(null), "rule-group-UNGROUPED");
  assert.equal(ruleSetGroupText(null, "en"), null);
  const definition =
    RULE_CATALOG_GROUP_DEFINITIONS[RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE];
  assert.deepEqual(
    ruleSetGroupText(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, "en"),
    { name: definition.nameEn, description: definition.descriptionEn },
  );
  assert.deepEqual(
    ruleSetGroupText(RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, "vi"),
    { name: definition.nameVi, description: definition.descriptionVi },
  );
});
