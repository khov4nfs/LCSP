// A benchmark must never release another thread's sandbox or stop a resumable case.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { retireSandbox } = require("./t40-local-sandbox.cjs");
test("only retire a finished T40 thread with matching Docker labels", () => {
  const state = {
    status: "COMPLETED",
    executionState: "SUCCEEDED",
    threadId: "thread",
    idle: true,
  };
  const hash = createHash("sha256").update(state.threadId).digest("hex");
  const id = "a".repeat(64);
  const calls = [];
  const docker = (cmd, args) => {
    calls.push(args);
    return id + "\n";
  };
  for (const patch of [
    { idle: false },
    { status: "RUNNING" },
    { executionState: "INTERRUPTED" },
    { threadId: null },
  ])
    retireSandbox({ ...state, ...patch }, docker);
  assert.equal(calls.length, 0);
  retireSandbox(state, () => "");
  retireSandbox(state, docker);
  assert.ok(calls[0].includes("label=lcsp.thread-id=" + hash));
  assert.ok(calls[0].includes("label=lcsp.repository-sandbox=true"));
  assert.deepEqual(calls[1], ["stop", "--time", "3", id]);
});
