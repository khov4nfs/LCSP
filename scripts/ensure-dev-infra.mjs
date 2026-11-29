import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";

/**
 * Local development infrastructure bootstrap (PostgreSQL + RabbitMQ).
 *
 * `pnpm run dev` runs `prisma migrate deploy` before anything else, so the
 * database named by DATABASE_URL must already accept connections. This script
 * makes that true on every run: it waits for the Docker daemon (launching
 * Docker Desktop on Windows/macOS when needed), starts the dev containers if
 * they are stopped, creates them from `.env` when they do not exist yet, and
 * waits until their TCP ports accept connections. Remote hosts are never touched.
 */

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const DOCKER_DAEMON_TIMEOUT_MS = 180_000;
const SERVICE_TIMEOUT_MS = 120_000;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * Describes the local containers the dev stack depends on. Credentials are read
 * from the same URLs the API and worker use, so the container always matches `.env`.
 */
export function buildInfraServices(env) {
  const services = [];

  const database = parseLocalEndpoint(env.DATABASE_URL, 5432);
  if (database) {
    services.push({
      name: "PostgreSQL",
      container: "lcsp-dev-pg",
      port: database.port,
      createArgs: [
        "run",
        "-d",
        "--name",
        "lcsp-dev-pg",
        "--restart",
        "unless-stopped",
        "-p",
        `127.0.0.1:${database.port}:5432`,
        "-v",
        "lcsp-dev-pg-data:/var/lib/postgresql/data",
        "-e",
        "POSTGRES_PASSWORD",
        "-e",
        `POSTGRES_DB=${database.database || "lcsp_dev"}`,
        "postgres:16",
      ],
      createEnv: { POSTGRES_PASSWORD: database.password },
    });
  }

  const broker = parseLocalEndpoint(env.RABBITMQ_URL, 5672);
  if (broker) {
    services.push({
      name: "RabbitMQ",
      container: "lcsp-dev-rabbitmq",
      port: broker.port,
      createArgs: [
        "run",
        "-d",
        "--name",
        "lcsp-dev-rabbitmq",
        "--restart",
        "unless-stopped",
        "-p",
        `127.0.0.1:${broker.port}:5672`,
        "-p",
        `127.0.0.1:${broker.port + 1}:15672`,
        "-e",
        "RABBITMQ_DEFAULT_USER",
        "-e",
        "RABBITMQ_DEFAULT_PASS",
        "-e",
        "RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS=-rabbit consumer_timeout undefined",
        "rabbitmq:3.13-management",
      ],
      createEnv: {
        RABBITMQ_DEFAULT_USER: broker.username,
        RABBITMQ_DEFAULT_PASS: broker.password,
      },
    });
  }

  return services;
}

/** Returns connection details for a loopback URL, or null for remote/unset URLs. */
export function parseLocalEndpoint(rawUrl, defaultPort) {
  if (!rawUrl) return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!LOCAL_HOSTS.has(url.hostname)) return null;
  return {
    port: url.port ? Number(url.port) : defaultPort,
    username: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//u, ""),
  };
}

/** Parses `netsh interface ipv4 show excludedportrange` output into [start, end] pairs. */
export function parseExcludedPortRanges(output) {
  const ranges = [];
  for (const line of output.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s*\*?\s*$/u.exec(line);
    if (match) ranges.push([Number(match[1]), Number(match[2])]);
  }
  return ranges;
}

/**
 * Windows (Hyper-V/WinNAT) reserves port ranges that change across reboots; Docker
 * cannot publish a port inside one ("forbidden by its access permissions").
 */
export function findExcludedPort(ports, ranges) {
  return ports.find((port) =>
    ranges.some(([start, end]) => port >= start && port <= end),
  );
}

function assertPortsNotReserved(services) {
  if (process.platform !== "win32") return;
  const result = spawnSync(
    "netsh",
    ["interface", "ipv4", "show", "excludedportrange", "protocol=tcp"],
    { encoding: "utf8", shell: false },
  );
  if (result.status !== 0) return;
  const ports = services.flatMap((service) => [service.port, service.port + 1]);
  const blocked = findExcludedPort(ports, parseExcludedPortRanges(result.stdout));
  if (blocked !== undefined) {
    throw new Error(
      `[dev-infra] TCP port ${blocked} is reserved by Windows (excluded port range), so Docker cannot publish it. ` +
        "Change the port in .env (DATABASE_URL / LANGGRAPH_CHECKPOINT_DATABASE_URL / RABBITMQ_URL) to one below 49152, " +
        "then `docker rm` the old lcsp-dev-* containers. Run `netsh interface ipv4 show excludedportrange protocol=tcp` to see reserved ranges.",
    );
  }
}

function docker(args, { env, quiet = true } = {}) {
  return spawnSync("docker", args, {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false,
    env: { ...process.env, ...env },
    stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function canConnect(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const finish = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(1_500);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

function daemonReady() {
  const result = docker(["version", "--format", "{{.Server.Version}}"]);
  return result.status === 0 && Boolean(result.stdout?.trim());
}

function launchDockerDesktop() {
  const candidates =
    process.platform === "win32"
      ? [
          path.join(
            process.env.ProgramFiles ?? "C:\\Program Files",
            "Docker",
            "Docker",
            "Docker Desktop.exe",
          ),
        ]
      : [];
  const executable = candidates.find((candidate) => existsSync(candidate));
  if (executable) {
    spawn(executable, [], {
      detached: true,
      stdio: "ignore",
      shell: false,
    }).unref();
    return true;
  }
  if (process.platform === "darwin") {
    spawn("open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
    return true;
  }
  return false;
}

async function ensureDockerDaemon() {
  if (daemonReady()) return;
  const launched = launchDockerDesktop();
  console.log(
    `[dev-infra] Docker daemon is not reachable; ${launched ? "starting Docker Desktop and " : ""}waiting up to ${DOCKER_DAEMON_TIMEOUT_MS / 1000}s.`,
  );
  const deadline = Date.now() + DOCKER_DAEMON_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(3_000);
    if (daemonReady()) return;
  }
  throw new Error(
    "[dev-infra] Docker daemon did not become ready. Start Docker Desktop and run `pnpm run dev` again.",
  );
}

function containerState(container) {
  const result = docker(["inspect", "--format", "{{.State.Running}}", container]);
  if (result.status !== 0) return "missing";
  return result.stdout.trim() === "true" ? "running" : "stopped";
}

async function ensureService(service) {
  if (await canConnect(service.port)) {
    console.log(`[dev-infra] ${service.name}: ready on 127.0.0.1:${service.port}.`);
    return;
  }

  const state = containerState(service.container);
  if (state === "stopped") {
    console.log(`[dev-infra] ${service.name}: starting container ${service.container}.`);
    const started = docker(["start", service.container]);
    if (started.status !== 0) {
      throw new Error(
        `[dev-infra] Could not start ${service.container}: ${started.stderr?.trim()}`,
      );
    }
  } else if (state === "missing") {
    console.log(`[dev-infra] ${service.name}: creating container ${service.container}.`);
    const created = docker(service.createArgs, { env: service.createEnv });
    if (created.status !== 0) {
      throw new Error(
        `[dev-infra] Could not create ${service.container}: ${created.stderr?.trim()}`,
      );
    }
  }
  // state === "running" but port closed: the service is still booting; just wait.

  const deadline = Date.now() + SERVICE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await canConnect(service.port)) {
      console.log(`[dev-infra] ${service.name}: ready on 127.0.0.1:${service.port}.`);
      return;
    }
    await sleep(1_000);
  }
  throw new Error(
    `[dev-infra] ${service.name} did not accept connections on 127.0.0.1:${service.port} within ${SERVICE_TIMEOUT_MS / 1000}s.`,
  );
}

/** PostgreSQL opens its TCP port before it can serve queries, so also wait for pg_isready. */
async function waitForPostgresReady(service) {
  const deadline = Date.now() + SERVICE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const result = docker(["exec", service.container, "pg_isready", "-U", "postgres"]);
    if (result.status === 0) return;
    await sleep(1_000);
  }
  throw new Error(`[dev-infra] ${service.name} is not accepting queries yet.`);
}

export async function ensureDevInfra(env) {
  const services = buildInfraServices(env);
  if (services.length === 0) {
    console.log("[dev-infra] No local infrastructure configured in .env; skipping.");
    return;
  }
  await ensureDockerDaemon();
  assertPortsNotReserved(services);
  for (const service of services) {
    await ensureService(service);
    if (service.container === "lcsp-dev-pg") {
      await waitForPostgresReady(service);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envFile = path.join(repoRoot, ".env");
  const fileEnv = existsSync(envFile) ? parse(readFileSync(envFile)) : {};
  ensureDevInfra({ ...fileEnv, ...process.env }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
