import assert from "node:assert/strict";
import { test } from "node:test";
import { WORKFLOW_STATUSES, type WorkflowNode } from "@lcsp/contracts/shared";
import { unusedQuota } from "../src/features/admin/utils/workflow-quota";

const node = (quota: number | undefined, status: WorkflowNode["status"]) =>
  ({ quota, status }) as WorkflowNode;

test("unused quota counts the researcher and its running children only", () => {
  const lead = node(5, WORKFLOW_STATUSES.running);
  const children = [
    node(2, WORKFLOW_STATUSES.running),
    node(1, WORKFLOW_STATUSES.completed),
  ];
  assert.equal(unusedQuota(lead, children), 2);
  assert.equal(
    unusedQuota(node(undefined, WORKFLOW_STATUSES.running), []),
    undefined,
  );
});
