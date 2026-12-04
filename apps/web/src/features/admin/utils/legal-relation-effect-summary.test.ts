import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  LEGAL_RELATION_EFFECT_STATES,
  legalDocumentRelationListSchema,
} from "@lcsp/contracts/legal-source";
import { summarizeLegalRelationEffects } from "./legal-relation-effect-summary";

const fixture = JSON.parse(
  await readFile(
    new URL(
      "../../../public/assets/mocks/legal-relations.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as { relations: unknown };
const [rejectedOrIdle, pending, blocked, informational] =
  legalDocumentRelationListSchema.parse(fixture.relations);

test("summarizeLegalRelationEffects counts acting, waiting and blocked relations and ignores the rest", () => {
  const summary = summarizeLegalRelationEffects([
    {
      ...rejectedOrIdle,
      effectEligibility: LEGAL_RELATION_EFFECT_STATES.ACTIVE,
    },
    pending,
    blocked,
    informational,
  ]);
  assert.deepEqual(summary, { acting: 1, waitingForDate: 1, blocked: 1 });
});

test("summarizeLegalRelationEffects returns zero counts when no relation changes legal effect", () => {
  assert.deepEqual(summarizeLegalRelationEffects([informational]), {
    acting: 0,
    waitingForDate: 0,
    blocked: 0,
  });
  assert.deepEqual(summarizeLegalRelationEffects([]), {
    acting: 0,
    waitingForDate: 0,
    blocked: 0,
  });
});
