// All-in-one demo setup: .env, dependencies, PostgreSQL + RabbitMQ, schema, demo data, then the app.
//   node scripts/demo-up.mjs              set up and start
//   node scripts/demo-up.mjs --no-start   set up only
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const isWindows = process.platform === "win32";

/** Fills the checked-in .env template with demo-only ports and freshly generated secrets. */
export function buildDemoEnv(template, { chromaPath } = {}) {
  const hex = () => randomBytes(32).toString("hex");
  const values = {
    // Non-default ports and a dedicated database keep an existing local install untouched.
    DATABASE_URL:
      "postgresql://postgres:postgres@127.0.0.1:5433/lcsp_demo?schema=public",
    RABBITMQ_URL: "amqp://guest:guest@127.0.0.1:5673",
    MFA_SECRET_ENCRYPTION_KEY: hex(),
    AUDIT_EXPORT_DOWNLOAD_SIGNING_SECRET: hex(),
    WORKER_API_KEY: hex(),
    WORKER_ENVELOPE_ENCRYPTION_KEY: hex(),
    BILLING_ADMISSION_MASTER_KEY: hex(),
    AI_CONFIGURATION_ENCRYPTION_KEY: hex(),
    GITHUB_CLI_CREDENTIAL_KEK_KEYRING: JSON.stringify({
      "kek-v1": randomBytes(32).toString("base64"),
    }),
    ANTHROPIC_BASE_URL: "",
  };
  let env = template;
  for (const [key, value] of Object.entries(values)) {
    const line = new RegExp(`^${key}=.*$`, "mu");
    if (!line.test(env)) throw new Error(`[demo] .env.example has no ${key}`);
    env = env.replace(line, () => `${key}=${value}`);
  }
  return chromaPath
    ? `${env.trimEnd()}\nLEGAL_CHROMA_PATH=${chromaPath}\n`
    : env;
}

function run(command, args, options = {}) {
  console.log(`\n[demo] ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    stdio: "inherit",
    // pnpm and uv are .cmd shims on Windows; every argument here is a fixed literal.
    shell: isWindows,
    ...options,
  });
  if (result.status !== 0) {
    console.error(`[demo] Failed: ${command} ${args.join(" ")}`);
    process.exit(result.status ?? 1);
  }
}

function assertPrerequisites() {
  const missing = ["pnpm", "docker", "uv", "git"].filter(
    (tool) => spawnSync(tool, ["--version"], { shell: isWindows }).status !== 0,
  );
  if (Number(process.versions.node.split(".")[0]) < 22)
    missing.push("Node.js >= 22");
  if (missing.length) {
    console.error(
      `[demo] Install first: ${missing.join(", ")} (see docs/release/INSTALL.vi.md)`,
    );
    process.exit(1);
  }
}

function main() {
  assertPrerequisites();

  const envFile = path.join(repoRoot, ".env");
  const chromaPath = path.join(repoRoot, ".chroma");
  if (existsSync(envFile)) {
    console.log("[demo] Keeping the existing .env");
  } else {
    const template = readFileSync(path.join(repoRoot, ".env.example"), "utf8");
    writeFileSync(
      envFile,
      // The Docker worker (Windows) cannot read a host path, so only native runs get one.
      buildDemoEnv(template, {
        chromaPath: isWindows ? undefined : chromaPath,
      }),
      { mode: 0o600 },
    );
    console.log("[demo] Created .env with generated secrets");
  }
  process.loadEnvFile(envFile);

  run("pnpm", ["install", "--frozen-lockfile"]);
  run("uv", ["sync", "--frozen", "--extra", "dev"], {
    cwd: path.join(repoRoot, "deepagents"),
  });
  run("node", ["scripts/ensure-dev-infra.mjs"]);
  run("pnpm", ["run", "build:runtime-packages"]);
  run("pnpm", ["run", "prisma:generate"]);
  run("pnpm", ["--filter", "@lcsp/api", "prisma:migrate:deploy"]);
  run("pnpm", ["--filter", "@lcsp/api", "exec", "tsx", "scripts/seed-demo.ts"]);
  run("pnpm", ["--filter", "@lcsp/api", "build"]); // dev:seed-pricing imports the built API
  run("pnpm", ["run", "dev:seed-pricing"]);
  run("node", ["scripts/seed-legal-dev.mjs", "all"], {
    env: {
      ...process.env,
      LEGAL_CHROMA_PATH: process.env.LEGAL_CHROMA_PATH || chromaPath,
    },
  });

  console.log(
    "\n[demo] Ready: http://localhost:3000  admin@lcsp.vn / customer@lcsp.vn, password Admin@123456",
  );
  if (!process.argv.includes("--no-start"))
    run("node", ["scripts/dev-entry.mjs"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main();
