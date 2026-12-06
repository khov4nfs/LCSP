# Admin system monitoring — initial PM2 integration

The host-side PM2 process `lcsp-system-monitoring` samples Linux CPU, memory, swap, root filesystem and running Docker container resource usage every five seconds. It atomically replaces one private JSON snapshot under `.cache/system-monitoring`; it does not collect raw logs, environment variables, repository content or Docker inspect payloads. Unknown container names are suppressed. Docker access inherits the existing VPS operator context and is not granted to the API or Web by this feature.

The Admin-only `GET /admin/system-monitoring` validates the bounded snapshot and flags samples older than 20 seconds. The existing Admin Overview polls via its authenticated BFF. PM2 release starts the collector through the ecosystem config. For Docker-only Fogewise deployments host metrics stay unavailable until a private host collector and snapshot transport are configured; native runtime occupancy can still be available. No public monitoring port is opened.

Verification: `node --test scripts/system-monitoring.test.mjs`; targeted NestJS reader spec; verify Customer and anonymous requests are rejected, Admin renders real metrics, stop the collector and confirm stale state. On VPS compare to `free -b`, `df -B1 /` and `docker stats --no-stream`. Check permissions on the private snapshot directory.

Scope not yet implemented: historical metrics, per-filesystem and Docker storage breakdown, agent lifecycle identity and spawn counters, structured live logs/SSE, alerting, Fogewise deployment integration, and live VPS verification. A running container is not an agent. Do not infer agent counts from these snapshots.


## Native agent runtime occupancy

The Admin API uses the configured existing Agent Server URL and worker credential
server-side to call only `GET /internal/execution-capacity`. No second agent
server, model call, paid observability service or database migration is needed.
The response contains aggregate physical occupancy, never threads or prompts.
Native runs, executing roots and reserved slots are distinct from logical
subagent creation counts. Missing, timed-out or invalid samples are unavailable
rather than zero; failure of one source does not suppress the other.

### Caddy ingress

Keep the existing LCSP HTTPS site and route the exact monitoring BFF endpoint
to the Web process when the site otherwise proxies API paths directly to NestJS.
For PM2 the Web process is bound to loopback port 3002. Example fragment to
adapt inside the existing site block, before a broad API handler:

```caddyfile
handle /api/admin/system-monitoring {
    reverse_proxy 127.0.0.1:3002
}
```

If the site already proxies the Web/BFF correctly, no Caddy change is necessary.
Do not expose port 2024, the raw Agent Server routes, the worker credential,
or the GET/POST execution-capacity endpoint via public ingress. The browser
must use LCSP session authentication and Admin authorization. Validate the
merged Caddy configuration and smoke-test Admin, Customer and anonymous access
before reload/production acceptance. This fragment is not a replacement for
the live site's configuration.

## LangGraph Studio (optional isolated development tool)

The official hosted Studio frontend can connect to a local development Agent
Server without a LangSmith login. It is not a self-hosted production dashboard.
LCSP's production entrypoint deliberately requires the LCSP-owned local_server
and rejects langgraph CLI execution; retain that guard and the persistent
checkpointer, admission, billing and lifecycle authorities.

For an isolated development checkout, use synthetic data, non-production
credentials and separate storage. Do not point a second server at production
checkpoint databases, queues, or customer repositories. Start the existing
dev CLI only when needed, on an unused loopback port:

```sh
export LANGSMITH_TRACING=false
export LANGCHAIN_TRACING_V2=false
export LANGGRAPH_CLI_NO_ANALYTICS=1
export LCSP_LANGSMITH_TRACING=false
# From the isolated deepagents checkout with dev dependencies installed:
uv run langgraph dev --host 127.0.0.1 --port 2025 --no-browser --no-reload
```

On a remote development host, prefer SSH port forwarding. An optional private
Caddy site can proxy the isolated development server, never the production
runtime:

```caddyfile
http://127.0.0.1:2026 {
    bind 127.0.0.1
    reverse_proxy 127.0.0.1:2025
}
```

Forward only this loopback listener with an authenticated SSH session
(`ssh -N -L 2026:127.0.0.1:2026 user@host`) and open
https://smith.langchain.com/studio/?baseUrl=http%3A%2F%2F127.0.0.1%3A2026
in the operator's browser. Browser CORS and local network permission support
must be verified; do not solve connection failures by publishing the API or
allowing arbitrary origins. Studio is interactive and can execute or modify
development state, not just observe it. No production data or production
credentials should be used in this workflow. This is an optional runbook,
not a production service or an embedded Studio integration.

Official references:
- https://docs.langchain.com/langsmith/quick-start-studio
- https://docs.langchain.com/langsmith/data-storage-and-privacy
- https://docs.langchain.com/oss/python/langgraph/local-server

Monitoring itself adds no LangSmith subscription or LLM invocation. Existing
VPS and model-provider charges still apply. Real browser, runtime and Caddy
validation remain required.


## Live execution workflow

Production retains the existing LCSP-owned runtime. A bounded in-process
observer records native transport runs and actual named agent graph callbacks.
Each invocation receives its own observation ID; callback ancestry resolves
parent agent instances, including repeated or nested native task delegations.
Only known graph roles become agent cards: planned task calls or unused
configured agents are not counted. Native run cards are transport groups,
not additional agents. Callback completion is not legal assessment approval;
native interrupts are displayed as waiting/interrupted and missing terminal
child callbacks as unknown.

`GET /internal/execution-workflow` requires the existing worker key and is
never exposed by Caddy. The Admin-only NestJS SSE endpoint
`/admin/workflow-monitoring/stream` shares one 1-second sampling loop across
connected clients. The authenticated Web BFF forwards the stream with
disconnect propagation. Full snapshots recover from missed frames; each
stream ends after 60 seconds to recheck authorization on reconnect. The UI
shows disconnected state after a silent stream, and separates transport
occupancy from graph agent counts.

If the existing Caddy site sends all API paths directly to NestJS, add the
following exact matcher alongside the monitoring BFF matcher, before the
general API handler. Do not expose the runtime's private port.

```caddyfile
handle /api/admin/workflow-monitoring/stream {
    reverse_proxy 127.0.0.1:3002 {
        flush_interval -1
    }
}
```

The live view holds at most 512 nodes, eight lifecycle/tool events per node,
and 8192 concurrent callback ancestry entries per native run. Completed
trees can be evicted together; overflow of live data is explicitly indicated.
The registry is process-local and resets on runtime restart. It is not
durable history or a global multi-runtime aggregator. Node detail events
are safe structured lifecycle records, not raw logs, reasoning, prompts,
repository files, credentials or tool contents.

Verification: run `pytest -q tests/test_workflow_monitor.py` from deepagents
with its existing dev dependencies; run API reader and contract tests, verify
the SSE guard rejects Customer/anonymous requests, then trigger two native
assessment runs with real delegated researcher invocations. Check instance
counts and parent edges against the native callbacks; verify terminal/error/
interrupt handling, reconnect, Caddy streaming, and absence of raw input.
This initial view covers named Assessment Root, preparation and declared
research/claim/general-purpose child graphs. Other uninstrumented business
phases must not be represented as fictitious agents.
