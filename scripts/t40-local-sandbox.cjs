// The Docker runtime keys each disposable repository by SHA-256 of the server thread.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");

/**
 * Business purpose: Free local tmpfs between T40 cases without losing the shared index.
 * Business rules: Require terminal audit and execution, no live slot and exact thread labels.
 * Execution flow: 1. Check the DB snapshot. 2. Resolve one immutable container ID. 3. Stop it.
 * Failure cases: Missing or ambiguous containers are left alone. Docker failures propagate.
 * Side effects: Stops only the selected local sandbox, leaving the DB and host cache intact.
 */
function retireSandbox(state, docker = execFileSync) {
  if (
    !state.idle ||
    !state.threadId ||
    !["COMPLETED", "FAILED", "CANCELLED"].includes(state.status) ||
    !["SUCCEEDED", "FAILED", "CANCELLED"].includes(state.executionState)
  )
    return;
  const hash = createHash("sha256").update(state.threadId).digest("hex");
  const options = { encoding: "utf8", timeout: 10000 };
  // Do not trust filenames supplied by the repository or race a container name reuse.
  const id = docker(
    "docker",
    [
      "ps",
      "--no-trunc",
      "-q",
      "--filter",
      "label=lcsp.repository-sandbox=true",
      "--filter",
      "label=lcsp.sandbox-image=lcsp-agent-runtime:lcsp-442-graphify-check",
      "--filter",
      "label=lcsp.thread-id=" + hash,
    ],
    options,
  ).trim();
  if (/^[0-9a-f]{64}$/.test(id))
    docker("docker", ["stop", "--time", "3", id], options);
}
module.exports = { retireSandbox };
