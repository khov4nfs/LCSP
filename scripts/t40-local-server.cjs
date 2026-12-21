// Keep benchmark processes on loopback services and the disposable local assessment DB.
const { spawn, spawnSync } = require("node:child_process");
const [mode] = process.argv.slice(2);
const db = new URL(process.env.DATABASE_URL);
const saver = new URL(process.env.LANGGRAPH_CHECKPOINT_DATABASE_URL);
if (
  [db, saver].some(
    (u) =>
      u.hostname !== "127.0.0.1" ||
      u.port !== "5432" ||
      u.pathname !== "/lcsp_dev",
  )
) {
  throw Error("Unexpected T40 database");
}
const env = {
  ...process.env,
  NODE_ENV: "development",
  LCSP_API_BASE_URL: "http://127.0.0.1:4000",
  NESTJS_API_BASE_URL: "http://127.0.0.1:4000",
  LANGSMITH_TRACING: "false",
  LCSP_LANGSMITH_TRACING: "false",
  PHOENIX_TRACING: "false",
};
let cmd = "pnpm",
  args,
  cwd = process.cwd();
if (mode === "api") {
  // Compile once per batch. A checkout or Prisma regeneration must never restart
  // the API mid-callback, and a broken build must not fall back to stale output.
  cwd += "/apps/api";
  const build = spawnSync("pnpm", ["run", "build"], {
    cwd,
    env,
    stdio: "inherit",
  });
  if (build.status !== 0) throw build.error ?? Error("T40 API build failed");
  cmd = process.execPath;
  args = ["dist/src/main.js"];
  Object.assign(env, {
    PORT: "4000",
    LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE: "1",
  });
} else if (mode === "worker") {
  // Keep Graphify reuse and repository sandbox settings inherited from the batch.
  cmd = ".venv/bin/python";
  args = ["entrypoint.py"];
  cwd += "/deepagents";
  delete env.AI_CREDENTIAL_ENCRYPTION_KEY;
  Object.assign(env, {
    PORT: "2024",
    LCSP_AGENT_RUNTIME_MODE: "production",
    LCSP_AGENT_RUNTIME_ROLE: "combined",
    LCSP_AGENT_RUNTIME_HOST: "127.0.0.1",
    LCSP_HOST_CAPACITY_FALLBACK: "1",
  });
} else if (mode === "web") {
  args = ["--dir", "apps/web", "dev"];
  Object.assign(env, {
    PORT: "3002",
    NEXT_PORT: "3002",
    NEXT_DIST_DIR: ".next/t40-local",
  });
} else {
  throw Error("Invalid T40 service");
}
const server = spawn(cmd, args, { env, cwd, stdio: "inherit" });
server.on("error", (error) => {
  console.error(error.code);
  process.exit(1);
});
server.on("exit", (code) => process.exit(code ?? 1));
