# Admin system monitoring — initial PM2 integration

The host-side PM2 process `lcsp-system-monitoring` samples Linux CPU, memory, swap, root filesystem and running Docker container resource usage every five seconds. It atomically replaces one private JSON snapshot under `.cache/system-monitoring`; it does not collect raw logs, environment variables, repository content or Docker inspect payloads. Unknown container names are suppressed. Docker access inherits the existing VPS operator context and is not granted to the API or Web by this feature.

The Admin-only `GET /admin/system-monitoring` validates the bounded snapshot and flags samples older than 20 seconds. The existing Admin Overview polls via its authenticated BFF. PM2 release starts the collector through the ecosystem config. For Docker-only Fogewise deployments the endpoint stays unavailable until a private host collector and snapshot transport are configured. No public monitoring port is opened.

Verification: `node --test scripts/system-monitoring.test.mjs`; targeted NestJS reader spec; verify Customer and anonymous requests are rejected, Admin renders real metrics, stop the collector and confirm stale state. On VPS compare to `free -b`, `df -B1 /` and `docker stats --no-stream`. Check permissions on the private snapshot directory.

Scope not yet implemented: historical metrics, per-filesystem and Docker storage breakdown, agent lifecycle identity and spawn counters, structured live logs/SSE, alerting, Fogewise deployment integration, and live VPS verification. A running container is not an agent. Do not infer agent counts from these snapshots.
