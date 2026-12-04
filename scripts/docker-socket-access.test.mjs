import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  DOCKER_DESKTOP_WINDOWS_SOCKET_GID,
  dockerSocketGroupArgs,
} from "./docker-socket-access.mjs";

test("a Linux host socket's own gid grants container access", () => {
  assert.deepEqual(
    dockerSocketGroupArgs({ platform: "linux", hostSocketGid: 998 }),
    ["--group-add", "998"],
  );
});

test("macOS Docker Desktop allows the container socket's root group", () => {
  // Docker Desktop presents the bind-mounted socket as root:root inside Linux even when the macOS symlink targets gid 20.
  assert.deepEqual(
    dockerSocketGroupArgs({ platform: "darwin", hostSocketGid: 20 }),
    ["--group-add", "20", "--group-add", "0"],
  );
});

test("Windows without a host socket joins Docker Desktop's root socket group", () => {
  assert.deepEqual(
    dockerSocketGroupArgs({ platform: "win32", hostSocketGid: null }),
    ["--group-add", String(DOCKER_DESKTOP_WINDOWS_SOCKET_GID)],
  );
});

test("an unknown host without a socket adds no group", () => {
  assert.deepEqual(
    dockerSocketGroupArgs({ platform: "linux", hostSocketGid: null }),
    [],
  );
});

test("the agent runtime container uses the shared socket group decision", async () => {
  const source = await readFile(new URL("./run.mjs", import.meta.url), "utf8");
  const start = source.indexOf("function dockerAgentRuntimeTarget()");
  const end = source.indexOf("function dockerWorkerEnv()");
  assert.ok(start >= 0 && end > start);
  const target = source.slice(start, end);
  assert.match(target, /dockerSocketGroupArgs\(/u);
  assert.match(target, /\.\.\.socketGroupArgs,/u);
});
