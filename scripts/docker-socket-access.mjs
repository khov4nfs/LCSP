/**
 * Group membership the non-root agent runtime container needs to reach the bind-mounted Docker socket.
 *
 * Docker Desktop on Windows exposes the daemon socket inside containers as `root:root` mode 0660, and the
 * Windows host has no `/var/run/docker.sock` to inspect, so the root group (gid 0) is the only group that
 * grants access. On Linux and macOS the host socket exists and its own gid is authoritative.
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
  if (hostSocketGid !== null) return ["--group-add", String(hostSocketGid)];
  if (platform === "win32")
    return ["--group-add", String(DOCKER_DESKTOP_WINDOWS_SOCKET_GID)];
  return [];
}
