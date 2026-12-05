import { z } from "zod";
import { RULE_CATALOG_GROUP_IDS } from "../assessment-domain/rule-groups.ts";

/** How one Assessment Rule differs between a base and a candidate Rule Set. */
export const RULE_SET_DIFF_CHANGE_KINDS = {
  ADDED: "ADDED",
  REMOVED: "REMOVED",
  CHANGED: "CHANGED",
} as const;
export type RuleSetDiffChangeKind =
  (typeof RULE_SET_DIFF_CHANGE_KINDS)[keyof typeof RULE_SET_DIFF_CHANGE_KINDS];

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const count = z.number().int().nonnegative();

export const ruleSetDiffEntrySchema = z.strictObject({
  assessmentRuleId: z.string().min(1),
  concept: z.string(),
  kind: z.enum(RULE_SET_DIFF_CHANGE_KINDS),
  // The UI filters using the group from the version supplying the row's concept. Older diff payloads can omit it.
  mainGroup: z.enum(RULE_CATALOG_GROUP_IDS).optional(),
  baseDigest: digest.nullable(),
  candidateDigest: digest.nullable(),
});

export const ruleSetDiffSchema = z
  .strictObject({
    baseRuleSetVersionId: z.uuid().nullable(),
    candidateRuleSetVersionId: z.uuid().nullable(),
    added: count,
    removed: count,
    changed: count,
    unchanged: count,
    /** Rules whose identifier exists on both sides; zero means the two sets share no identity. */
    overlap: count,
    entries: z.array(ruleSetDiffEntrySchema),
  })
  .refine(
    (value) =>
      value.entries.length === value.added + value.removed + value.changed,
    { message: "Diff entries must equal added + removed + changed" },
  );
export type RuleSetDiff = z.infer<typeof ruleSetDiffSchema>;
