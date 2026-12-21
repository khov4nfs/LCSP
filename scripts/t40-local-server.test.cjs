const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");

test("T40 runs the compiled local API independently of source changes", () => {
  // Capture the actual launch commands without starting a real server or reading credentials.
  const launches = [];
  const env = {
    DATABASE_URL: "postgresql://127.0.0.1:5432/lcsp_dev",
    LANGGRAPH_CHECKPOINT_DATABASE_URL: "postgresql://127.0.0.1:5432/lcsp_dev",
  };
  const spawn = (cmd, args, options) => {
    launches.push({ cmd, args, options });
    return { on() {}, status: 0 };
  };
  runInNewContext(
    readFileSync(require.resolve("./t40-local-server.cjs"), "utf8"),
    {
      URL,
      require: () => ({ spawn, spawnSync: spawn }),
      process: {
        argv: ["node", "server", "api"],
        env,
        cwd: process.cwd,
        execPath: process.execPath,
      },
    },
  );
  const api = launches.at(-1);
  assert.equal(api.cmd, process.execPath);
  assert.equal(api.args.at(-1), "dist/src/main.js");
  assert.equal(api.options.cwd, process.cwd() + "/apps/api");
  assert.equal(api.options.env.NODE_ENV, "development");
  assert.equal(api.options.env.PORT, "4000");
  assert.doesNotMatch(
    JSON.stringify(launches.map(({ args }) => args)),
    /start:dev|--watch/,
  );
});
