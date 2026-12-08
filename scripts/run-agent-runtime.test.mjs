import vm from "node:vm";
import path from "node:path";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const source = await readFile(new URL("./run.mjs", import.meta.url), "utf8");

test("agent-runtime startup does not rely on generated managed build state", () => {
  const retiredCli = ["m", "d", "a"].join("");
  const legacyBuildDir = [".", retiredCli].join("");
  const legacyDevCommand = new RegExp(
    `\\b${[retiredCli, "dev"].join("\\s+")}\\b`,
    "u",
  );
  const start = source.indexOf("function prepareAgentRuntime()");
  const end = source.indexOf("function stopStaleAgentRuntimeProcesses()");
  assert.ok(start >= 0 && end > start);

  const prepareRuntime = source.slice(start, end);
  assert.match(prepareRuntime, /stopStaleAgentRuntimeProcesses\(\);/u);
  assert.doesNotMatch(prepareRuntime, /mkdirSync/u);
  assert.doesNotMatch(source, /managedAgentPersistenceDir/u);
  assert.doesNotMatch(
    source,
    new RegExp(
      `path\\.join\\(\\s*workerRoot,\\s*["']${legacyBuildDir}["'],\\s*["']build["']`,
      "u",
    ),
  );
  assert.doesNotMatch(source, legacyDevCommand);
});

test("dev supervisor identifies the child that terminates the stack", () => {
  const retiredSandboxMessage = ["LangSmith", "Sandbox", "access"].join(" ");
  assert.ok(
    source.includes(
      "[run] ${member} exited with code ${code}. Stopping remaining processes.",
    ),
  );
  assert.ok(!source.includes(retiredSandboxMessage));
  assert.match(source, /pnpm dev:app/u);
});

test("agent runtime disables LangSmith control-plane env unless explicitly enabled", () => {
  assert.match(source, /function hardenLangSmithEnv\(env\)/u);
  assert.match(source, /LCSP_LANGSMITH_TRACING/u);
  assert.match(source, /LANGGRAPH_CLOUD_LICENSE_KEY/u);
  assert.match(source, /LANGSMITH_TRACING = "false"/u);
  assert.match(source, /LANGCHAIN_TRACING_V2 = "false"/u);
});

test("local dev starts the capacity-aware runtime and its bridge together", () => {
  const target = source.slice(source.indexOf("  agent_runtime: {"), source.indexOf("  docker_worker_build: {"));
  assert.match(target, /entrypoint\.py/u);
  assert.match(target, /LCSP_AGENT_RUNTIME_MODE: "production"/u);
  assert.match(target, /LCSP_AGENT_RUNTIME_ROLE: "combined"/u);
  assert.match(target, /LCSP_AGENT_RUNTIME_HOST: "127\.0\.0\.1"/u);
  assert.match(source, /dev: \["api", "web", "agent_runtime", "phoenix"\]/u);
});

test("agent runtime sets explicit local runtime concurrency", () => {
  assert.match(source, /LCSP_AGENT_RUNTIME_JOBS_PER_WORKER/u);
  assert.match(source, /resolvePositiveInteger/u);
  // A second broker slot must have a matching local LangGraph slot by default.
  assert.match(
    source,
    /const agentRuntimeJobsPerWorker = resolvePositiveInteger\([\s\S]*?LCSP_AGENT_RUNTIME_BOUNDARY_WORKERS \?\?[\s\S]*?"2",/u,
  );
});

test("the full dev scope reserves headroom for one Root alongside the dev services", () => {
  const memoryLimits = /const devMemoryLimits = \{([^}]+)\}/u.exec(source)?.[1];
  assert.match(memoryLimits ?? "", /\bdev: "8G"/u);
});

test("local native runs and recovery start only after Nest accepts callbacks", () => {
  const group = source.slice(source.indexOf("async function runGroup("));
  const nativeStartup = group.slice(
    group.indexOf('if (member === "agent_runtime")'),
    group.indexOf("cleanupDockerWorkerContainer(target)"),
  );
  // The readiness gate and duplicate-launch preflight must use the same port.
  assert.ok(nativeStartup.includes("const apiPort = targets.api.healthPort"));
  assert.ok(nativeStartup.includes('await waitForPort("127.0.0.1", apiPort'));
});

test(
  "a second full launch rejects an occupied API port before building",
  {
    skip:
      process.platform !== "linux" || spawnSync("ss", ["-ltn"]).status !== 0,
  },
  async (t) => {
    const listener = net.createServer();
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    t.after(() => listener.close());
    const port = listener.address().port;
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./run.mjs", import.meta.url)), "dev_preflight"],
      { env: { ...process.env, PORT: String(port) }, encoding: "utf8" },
    );
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`target=api health_port=${port}`));
  },
);

test("optional observability failure does not stop Agent Runtime services", () => {
  assert.match(source, /optional: target\.optional === true/u);
  assert.match(
    source,
    /if \(optional\) \{[\s\S]*core dev services remain running\.[\s\S]*return;/u,
  );
  assert.match(source, /phoenix: \{[\s\S]*optional: true,/u);
});

test("docker worker env forwards provider credentials and the Anthropic endpoint", async () => {
  const credentials = await readFile(
    new URL("../deepagents/provider_credentials.py", import.meta.url),
    "utf8",
  );
  const table = credentials.slice(
    credentials.indexOf("PROVIDER_KEY_ENV = {"),
    credentials.indexOf("}", credentials.indexOf("PROVIDER_KEY_ENV = {")),
  );
  const keyEnvNames = [...table.matchAll(/"([A-Z0-9_]+_API_KEY)"/gu)].map(
    ([, name]) => name,
  );
  assert.ok(keyEnvNames.length >= 4, "provider key table must be parsed");

  const start = source.indexOf("function dockerWorkerEnv()");
  const end = source.indexOf("return {", start);
  assert.ok(start >= 0 && end > start);
  const workerEnv = source.slice(start, end);
  for (const name of keyEnvNames) {
    assert.match(
      workerEnv,
      new RegExp(`"${name}"`, "u"),
      `${name} is not forwarded`,
    );
  }
  assert.match(workerEnv, /"ANTHROPIC_BASE_URL"/u);
  assert.match(workerEnv, /"INCEPTION_BASE_URL"/u);
  assert.match(workerEnv, /"APX_BASE_URL"/u);
  assert.match(workerEnv, /"LLM_PROVIDER_TIMEOUT_SECONDS"/u);
  // The timeout is shared by every provider; per-provider variants are not forwarded.
  assert.doesNotMatch(workerEnv, /LLM_PROVIDER_TIMEOUT_SECONDS_/u);
});

// Exercise the actual launcher function rather than only matching its source text.
test("worker launcher strips the server AI encryption master while API retains it", () => {
  const start = source.indexOf("function buildSpawnEnv(target)");
  const end = source.indexOf("function hardenLangSmithEnv", start);
  const fakeProcess = {
    env: { AI_CONFIGURATION_ENCRYPTION_KEY: "server-only-master" },
    platform: "linux",
  };
  const build = vm.runInNewContext(`(${source.slice(start, end)})`, {
    process: fakeProcess,
    path,
    hardenLangSmithEnv: () => {},
    isDarwin: false,
  });
  assert.equal(
    build({ env: {}, scrubVirtualEnv: true }).AI_CONFIGURATION_ENCRYPTION_KEY,
    undefined,
  );
  assert.equal(
    build({ env: {}, keepAiEncryptionKey: true }).AI_CONFIGURATION_ENCRYPTION_KEY,
    "server-only-master",
  );
  assert.equal(
    fakeProcess.env.AI_CONFIGURATION_ENCRYPTION_KEY,
    "server-only-master",
  );
});
