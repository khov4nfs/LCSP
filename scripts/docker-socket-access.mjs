/**
 * Group membership the non-root agent runtime container needs to reach the bind-mounted Docker socket.
 *
 * Docker Desktop on Windows exposes the daemon socket inside containers as `root:root` mode 0660, and the
 * Windows host has no `/var/run/docker.sock` to inspect, so the root group (gid 0) grants access.
 * Docker Desktop on macOS can present a root-owned socket inside Linux even when the host symlink has another gid.
 * Linux uses the host socket's gid.
 */
export const DOCKER_DESKTOP_WINDOWS_SOCKET_GID = 0;

/**
 * Returns the `docker run` arguments that let the container user open the mounted Docker socket.
 *
 * @param {{ platform: NodeJS.Platform, hostSocketGid: number | null }} input
 *   `hostSocketGid` is the gid of the host's `/var/run/docker.sock`, or null when the host has none.
 * @returns {string[]} `["--group-add", gid]`, or an empty list when no group is known to grant access.
 */
export function dockerSocketGroupArgs({ platform, hostSocketGid }) {
  // Why: macOS host socket metadata may differ from the bind-mounted socket's Linux ownership.
  // How: join both groups so Docker Desktop's root-owned socket remains accessible without changing the non-root user.
  // Invariant: this affects only local Docker socket access; it does not alter billing or API authorization.
  if (platform === "darwin" && hostSocketGid !== null)
    return ["--group-add", String(hostSocketGid), "--group-add", "0"];
  if (hostSocketGid !== null) return ["--group-add", String(hostSocketGid)];
  if (platform === "win32")
    return ["--group-add", String(DOCKER_DESKTOP_WINDOWS_SOCKET_GID)];
  return [];
}
