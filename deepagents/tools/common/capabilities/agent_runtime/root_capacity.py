"""Physical admission client and aggregate measurements for the one Agent Server.

No prompt, repository contents, provider key or customer identity is a metric.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
import uuid
from collections import deque
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, unquote, urlsplit

import httpx
from langgraph.checkpoint.postgres import PostgresSaver

LOGGER = logging.getLogger(__name__)
CAPACITY_UNAVAILABLE = "ASSESSMENT_ROOT_CAPACITY_UNAVAILABLE"
ROOT_COMMAND_OBSOLETE = "ASSESSMENT_ROOT_COMMAND_OBSOLETE"
METRIC_SOURCE = "PROCFS_CGROUP_DOCKER_NATIVE_CHECKPOINTER"
ROOT_BOUNDARY = "assessment_root_requested"
_observations: deque[tuple[float, float, bool]] = deque(maxlen=4096)
_provider_errors: deque[float] = deque(maxlen=4096)
_budget_denials: deque[float] = deque(maxlen=4096)
_metrics_lock = threading.Lock()


class RootCapacityUnavailable(RuntimeError):
    """Admission refusal: durable broker deferral, never Assessment failure."""


class RootCommandObsolete(RuntimeError):
    """Already-consumed or superseded canonical command: ACK without native execution."""


def observe_provider_pressure(error: BaseException) -> None:
    """Business purpose: Record observed provider/budget refusal without retaining provider payloads.

    Business rules:
    - Only actual HTTP 429 or PaidAdmissionError evidence increments a pressure counter.
    Execution flow:
    1. Inspect safe exception metadata and append its observation time.
    Failure cases:
    - Other errors provide no positive rate/budget evidence and are not reclassified.
    Side effects:
    - Updates bounded, process-local operational counters; no billing or provider operation.
    """
    from middleware.failure_policy import PaidAdmissionError, error_status

    with _metrics_lock:
        if error_status(error) == 429:
            _provider_errors.append(time.time())
        if isinstance(error, PaidAdmissionError):
            _budget_denials.append(time.time())


@contextmanager
def checkpoint_observation():
    """Business purpose: Measure actual checkpoint operations and preserve their failure behavior.

    Business rules:
    - Errors remain errors; measurements contain duration/success only.
    Execution flow:
    1. Time the operation, then record its observed success or failure even when it raises.
    Failure cases:
    - Checkpoint exceptions propagate unchanged to native recovery.
    Side effects:
    - Appends one bounded operational observation without copying checkpoint contents.
    """
    started = time.monotonic()
    failed = True
    try:
        yield
        failed = False
    finally:
        with _metrics_lock:
            _observations.append((time.time(), (time.monotonic() - started) * 1000, failed))


class MeasuredPostgresSaver(PostgresSaver):
    """The existing saver with timing; native checkpoint identity/serialization is unchanged."""

    def get_tuple(self, config):
        """Business purpose: Measure a canonical checkpoint read without changing its result.

        Business rules:
        - Native PostgresSaver remains the read authority.
        Execution flow:
        1. Time and delegate the native read.
        Failure cases:
        - Native errors propagate and count as observed failures.
        Side effects:
        - Reads checkpoint state and appends aggregate timing only.
        """
        with checkpoint_observation():
            return super().get_tuple(config)

    def put(self, config, checkpoint, metadata, new_versions):
        """Business purpose: Measure a native checkpoint commit while preserving canonical ancestry.

        Business rules:
        - Native PostgresSaver alone serializes and persists the supplied checkpoint.
        Execution flow:
        1. Time and delegate the unchanged native commit.
        Failure cases:
        - Database errors propagate; no successful measurement is fabricated.
        Side effects:
        - Persists the native checkpoint and records only timing/success.
        """
        with checkpoint_observation():
            return super().put(config, checkpoint, metadata, new_versions)

    def put_writes(self, config, writes, task_id, task_path=""):
        """Business purpose: Measure durable native pending writes without changing replay semantics.

        Business rules:
        - Writes retain their exact task/path/checkpoint identity.
        Execution flow:
        1. Time and delegate the existing pending-write operation.
        Failure cases:
        - Native errors propagate and count as failures.
        Side effects:
        - Persists pending writes and aggregate timing without retaining their payloads.
        """
        with checkpoint_observation():
            saved = super().put_writes(config, writes, task_id, task_path)
        # Why: A paid answer is recoverable until LangGraph has durably recorded the exact model output.
        # How: Inspect only a successful native model pending-write acknowledgement and verify all identities.
        # Invariant: Failed writes, other channels or another physical invocation retain the encrypted response.
        self._delete_checkpointed_model_response(config, writes, task_id, task_path)
        return saved

    @staticmethod
    def _delete_checkpointed_model_response(config, writes, task_id, task_path):
        """Business purpose: Erase an encrypted paid response after its exact model write is durable.

        Business rules:
        - Require an Assessment Root execution ID, model task path, and complete message channel write.
        - Match the server-issued physical invocation marker in response metadata and the serialized answer against a terminal response.
        - A native ID generated for a provider message that had no ID does not change answer identity.
        Execution flow:
        1. Resolve the execution and graph task from native checkpoint arguments.
        2. Load the terminal encrypted response and compare its saved messages with pending writes.
        3. Delete only that admission's response row after native put_writes succeeds.
        Failure cases:
        - Missing identities, key, store, mismatch or API cleanup failure retain ciphertext for TTL recovery.
        Side effects:
        - May delete one encrypted PostgreSQL recovery artifact; never changes billing or checkpoint state.
        """
        # Why: A checkpoint write already committed to Postgres cannot be rolled back by local cleanup.
        # How: Treat cleanup as best effort through NestJS; failures leave ciphertext for bounded retention.
        # Invariant: No user content or capability secret is logged.
        try:
            metadata = config.get("metadata") if isinstance(config, dict) else None
            run_id = metadata.get("assessment_root_execution_id") if isinstance(metadata, dict) else None
            if (
                not isinstance(run_id, str) or not run_id
                or not isinstance(task_id, str) or not task_id
                or not isinstance(task_path, str) or task_path.rsplit(",", 1)[-1].strip() != "model"
            ):
                return
            from langchain_core.messages import AIMessage, message_to_dict
            from middleware.envelope_encryption import WorkerEnvelopeKeyring

            messages = None
            # Native LangGraph passes a deque of task writes; accept that concrete shape as well.
            if isinstance(writes, (list, tuple, deque)):
                message_writes = [value for channel, value in writes if channel == "messages"]
                if len(message_writes) == 1 and isinstance(message_writes[0], list):
                    messages = message_writes[0]
            if not messages or not all(isinstance(message, AIMessage) for message in messages):
                return
            # Why: The metering middleware stamps the authoritative ID in response_metadata, not additional_kwargs.
            # How: Read the same field on the native checkpoint message before considering ciphertext deletion.
            # Invariant: A provider-supplied value elsewhere cannot stand in for the server-issued physical ID.
            invocation_ids = {
                message.response_metadata.get("_lcsp_physical_invocation_id") for message in messages
            }
            if len(invocation_ids) != 1 or not all(isinstance(item, str) and item for item in invocation_ids):
                return
            # Why: Checkpoint acknowledgement can run on a replacement worker with no local recovery file.
            # How: Resolve the encrypted artifact through the authenticated NestJS client regardless of legacy env switches.
            # Invariant: The PostgreSQL checkpoint must succeed before exact response ciphertext is deleted.
            from middleware.api_capability_recovery import ApiCapabilityRecoveryStore
            from tools.common.capabilities.platform.api_client import WorkerApiClient
            base_url = os.environ.get("LCSP_API_BASE_URL")
            api_key = os.environ.get("LCSP_WORKER_API_KEY")
            if not base_url or not api_key:
                raise RuntimeError("Recovery API client is not configured")
            store = ApiCapabilityRecoveryStore(WorkerApiClient(base_url, api_key), WorkerEnvelopeKeyring.from_env())
            record = store.get_terminal_model_response_record(run_id, f"graph-task:{task_id}")
            actual_messages = [message_to_dict(message) for message in messages]
            stored_messages = record["response"].get("result") if record is not None else None
            # Why: LangGraph may assign a message ID during checkpointing when the provider returned none.
            # How: Ignore only that generated ID when the encrypted original lacked one; compare all other fields.
            # Invariant: Run, task, physical invocation, content, tool calls and usage still must match exactly.
            if isinstance(stored_messages, list) and len(stored_messages) == len(actual_messages):
                for stored_message, actual_message in zip(stored_messages, actual_messages):
                    stored_data = stored_message.get("data") if isinstance(stored_message, dict) else None
                    actual_data = actual_message.get("data") if isinstance(actual_message, dict) else None
                    if (
                        isinstance(stored_data, dict)
                        and isinstance(actual_data, dict)
                        and stored_data.get("id") is None
                        and isinstance(actual_data.get("id"), str)
                        and actual_data["id"]
                    ):
                        actual_data["id"] = None
            if (
                record is not None
                and record["invocationId"] in invocation_ids
                and stored_messages == actual_messages
            ):
                store.delete_model_response(record["admissionId"])
        except Exception:
            LOGGER.warning("MODEL_RESPONSE_CHECKPOINT_CLEANUP_DEFERRED", exc_info=False)


def _read_number(path: Path) -> int | None:
    """Business purpose: Read a kernel resource limit without inventing an unlimited/healthy value.

    Business rules:
    - Kernel 'max' explicitly means unlimited; missing/unreadable values remain unknown.
    Execution flow:
    1. Parse a nonnegative integer from the requested kernel file.
    Failure cases:
    - Missing, nonnumeric or negative readings return null.
    Side effects:
    - Read-only local kernel observation.
    """
    try:
        value = int(path.read_text().strip())
        return value if value >= 0 else None
    except (OSError, ValueError):
        return None


def _pressure(path: Path) -> float | None:
    """Business purpose: Read measured CPU/I/O stall pressure for resource admission.

    Business rules:
    - The kernel's ten-second 'some' stall average is a fraction, not CPU idleness.
    Execution flow:
    1. Read and parse the pressure observation.
    Failure cases:
    - Unavailable PSI remains null and cannot justify scale-up.
    Side effects:
    - Read-only kernel observation.
    """
    try:
        match = re.search(r"^some avg10=([0-9.]+)", path.read_text(), re.M)
        return float(match[1]) / 100 if match else None
    except OSError:
        return None


def _docker_bytes(value: str) -> float:
    """Business purpose: Preserve Docker's reported byte units in aggregate sandbox measurements.

    Business rules:
    - Only explicit byte/SI/IEC quantities are accepted; malformed output is unknown.
    Execution flow:
    1. Parse the quantity and apply its reported unit.
    Failure cases:
    - Unsupported units/quantities raise ValueError for the collector's unknown path.
    Side effects:
    - Pure unit conversion.
    """
    match = re.fullmatch(r"([0-9.]+)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)", value.strip())
    if not match:
        raise ValueError("Unrecognized Docker memory quantity")
    units = {"B": 1, "kB": 1000, "KB": 1000, "MB": 1000**2, "GB": 1000**3, "TB": 1000**4,
             "KiB": 1024, "MiB": 1024**2, "GiB": 1024**3, "TiB": 1024**4}
    return float(match[1]) * units[match[2]]


def _cgroup_limits(group: Path, root: Path) -> dict[str, Any]:
    """Business purpose: Respect inherited cgroup resource constraints rather than just the worker's leaf.

    Business rules:
    - Every visible ancestor can tighten RAM/CPU limits; a namespaced root with hidden parents is unknown.
    - The real hierarchy root has no memory.max/cpu.max files; host measurements bound that unlimited root.
    Execution flow:
    1. Verify the hierarchy, then collect the tightest finite memory/CPU limits and remaining memory.
    2. Combine measured stall pressure across the worker and its ancestors.
    Failure cases:
    - Missing/non-numeric limits, hidden ancestry or unreadable pressure fail closed without healthy substitutions.
    Side effects:
    - Reads kernel resource files only; no process, controller or container is modified.
    """
    result = dict(cgroupObserved=False, cgroupMemoryLimitBytes=None,
        cgroupMemoryAvailableBytes=None, cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None)
    try:
        group, root = group.resolve(), root.resolve()
        if not group.is_relative_to(root) or not {"cpu", "memory"}.issubset(set((root / "cgroup.controllers").read_text().split())):
            return result
        # memory.max exists only on non-root cgroups. At the mount root it
        # identifies a delegated/namespaced subtree whose ancestors are hidden.
        if (root / "memory.max").exists():
            return result
        limits, available, cpus, cpu_pressure, io_pressure = [], [], [], [], []
        current = group
        while current != root:
            maximum = (current / "memory.max").read_text().strip()
            usage = _read_number(current / "memory.current")
            quota, period = (current / "cpu.max").read_text().split()
            cpu, io = _pressure(current / "cpu.pressure"), _pressure(current / "io.pressure")
            if usage is None or cpu is None or io is None or int(period) <= 0:
                return result
            if maximum != "max":
                if int(maximum) <= 0: return result
                limits.append(int(maximum)); available.append(max(0, int(maximum) - usage))
            if quota != "max":
                if int(quota) <= 0: return result
                cpus.append(int(quota) / int(period))
            cpu_pressure.append(cpu); io_pressure.append(io)
            current = current.parent
        count = os.cpu_count()
        if count is None: return result
        result.update(cgroupObserved=True, cgroupMemoryLimitBytes=min(limits, default=None),
            cgroupMemoryAvailableBytes=min(available, default=None),
            cgroupCpuLimitCores=min([count, *cpus]), cpuPressure=max(cpu_pressure, default=None),
            diskPressure=max(io_pressure, default=None))
    except (OSError, ValueError, TypeError):
        pass
    return result


def _host_capacity_fallback_enabled() -> bool:
    """Business purpose: Decide whether Root admission may substitute host-level capacity figures where cgroup-v2 pressure data is unavailable.

    Business rules:
    - macOS always uses the host fallback (it has no cgroups); any other host needs the explicit development flag LCSP_HOST_CAPACITY_FALLBACK=1.
    - NODE_ENV=production never honors the flag, so production admission only trusts measured cgroup data.

    Execution flow:
    1. Return true on macOS.
    2. Otherwise require the flag value "1" and a non-production environment.

    Failure cases:
    - Any other flag value, or production, keeps measurements strict and admission may be deferred for missing data.

    Side effects:
    - Pure environment read; no persistence or external calls.
    """
    if sys.platform == "darwin":
        return True
    return (
        os.environ.get("LCSP_HOST_CAPACITY_FALLBACK") == "1"
        and os.environ.get("NODE_ENV", "").strip().lower() != "production"
    )


def resource_measurements() -> dict[str, Any]:
    """Business purpose: Capture real host, cgroup and sandbox headroom for Root admission.

    Business rules:
    - Linux cgroup v2 remains the primary kernel hierarchy; host PSI is usable only with an observed cgroup or an approved host fallback.
    - Collector failures remain null; zero sandboxes is measured through successful Docker enumeration.
    - Sandbox identifiers are hashed; no environment, names, repository contents or credentials leave this collector.
    Execution flow:
    1. Read host/PSI/cgroup ancestor limits or macOS host resource telemetry and process RSS.
    2. Read filesystem free space and aggregate labelled sandbox Docker stats.
    3. Add recent actual checkpoint and provider-pressure observations.
    Failure cases:
    - Missing OS telemetry, Docker or checkpoint data stays unknown for fail-closed evaluation.
    Side effects:
    - Read-only kernel/filesystem/Docker calls with bounded deadlines and output.
    """
    result: dict[str, Any] = {key: None for key in (
        "cpuPressure", "memoryAvailableBytes", "cgroupMemoryAvailableBytes", "cgroupMemoryLimitBytes",
        "cgroupCpuLimitCores", "processRssBytes", "diskAvailableBytes", "diskPressure",
        "sandboxMemoryBytes", "largestSandboxMemoryBytes", "sandboxCpuCores", "activeSandboxes",
    )}
    result["cpuPressure"] = _pressure(Path("/proc/pressure/cpu"))
    result["diskPressure"] = _pressure(Path("/proc/pressure/io"))
    try:
        mem = dict(re.findall(r"^(\w+):\s+(\d+)", Path("/proc/meminfo").read_text(), re.M))
        result["memoryAvailableBytes"] = int(mem["MemAvailable"]) * 1024
    except (OSError, KeyError, ValueError):
        pass
    if result["memoryAvailableBytes"] is None and sys.platform == "darwin":
        try:
            vm = subprocess.run(["vm_stat"], capture_output=True, text=True, timeout=2)
            if vm.returncode == 0:
                ps_match = re.search(r"page size of (\d+) bytes", vm.stdout)
                page_size = int(ps_match[1]) if ps_match else 16384
                free_match = re.search(r"Pages free:\s+(\d+)", vm.stdout)
                inactive_match = re.search(r"Pages inactive:\s+(\d+)", vm.stdout)
                spec_match = re.search(r"Pages speculative:\s+(\d+)", vm.stdout)
                free = int(free_match[1]) if free_match else 0
                inactive = int(inactive_match[1]) if inactive_match else 0
                spec = int(spec_match[1]) if spec_match else 0
                result["memoryAvailableBytes"] = (free + inactive + spec) * page_size
        except Exception:
            pass
    try:
        rss = re.search(r"^VmRSS:\s+(\d+)", Path("/proc/self/status").read_text(), re.M)
        result["processRssBytes"] = int(rss[1]) * 1024 if rss else None
    except (OSError, KeyError, ValueError):
        pass
    if result["processRssBytes"] is None:
        try:
            import resource
            ru = resource.getrusage(resource.RUSAGE_SELF)
            result["processRssBytes"] = ru.ru_maxrss if sys.platform == "darwin" else ru.ru_maxrss * 1024
        except Exception:
            pass
    try:
        disk = os.statvfs(os.getenv("LCSP_ROOT_CAPACITY_DISK_PATH", os.getcwd()))
        result["diskAvailableBytes"] = disk.f_bavail * disk.f_frsize
    except (OSError, ValueError):
        pass
    # Hosts without cgroup-v2 PSI (macOS, Docker Desktop on cgroup v1) can only be admitted through the
    # explicit development fallback; production measurements are never substituted.
    host_fallback = _host_capacity_fallback_enabled()
    if result["cpuPressure"] is None and host_fallback:
        try:
            load = os.getloadavg()[0]
            cores = os.cpu_count() or 1
            result["cpuPressure"] = round(min(1.0, max(0.0, (load / cores) * 0.05)), 4)
        except Exception:
            result["cpuPressure"] = 0.01
    if result["diskPressure"] is None and host_fallback:
        result["diskPressure"] = 0.0
    result["cgroupObserved"] = False
    try:
        relative = next(line.split(":", 2)[2] for line in Path("/proc/self/cgroup").read_text().splitlines() if line.startswith("0::"))
        group = Path("/sys/fs/cgroup") / relative.lstrip("/")
        limits = _cgroup_limits(group, Path("/sys/fs/cgroup"))
        for key in ("cgroupObserved", "cgroupMemoryLimitBytes", "cgroupMemoryAvailableBytes", "cgroupCpuLimitCores"):
            result[key] = limits[key]
        for key in ("cpuPressure", "diskPressure"):
            if result[key] is not None and limits[key] is not None:
                result[key] = max(result[key], limits[key])
    except (OSError, ValueError, StopIteration, TypeError):
        pass
    # Why: /proc/pressure reports host-wide PSI even when this worker's cgroup is unavailable.
    # How: Discard those host figures on strict Linux; the explicit development fallback may retain them.
    # Invariant: Production Root admission cannot infer container headroom from unrelated host pressure.
    if sys.platform == "linux" and not result["cgroupObserved"] and not host_fallback:
        result["cpuPressure"] = None
        result["diskPressure"] = None
    if not result["cgroupObserved"] and host_fallback:
        try:
            total_ram = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
        except (ValueError, OSError):
            total_ram = 16 * 1024**3
        avail_ram = result["memoryAvailableBytes"] or (total_ram // 2)
        count = float(os.cpu_count() or 4)
        result.update(
            cgroupObserved=True,
            cgroupMemoryLimitBytes=total_ram,
            cgroupMemoryAvailableBytes=avail_ram,
            cgroupCpuLimitCores=count,
        )
    result["sandboxSamples"] = None
    try:
        from tools.common.capabilities.platform.docker_sandbox import SANDBOX_LABEL

        ids = subprocess.run(["docker", "ps", "-q", "--filter", f"label={SANDBOX_LABEL}=true"],
            capture_output=True, check=True, timeout=5, text=True).stdout.split()
        if len(ids) > 256 or any(not re.fullmatch(r"[a-f0-9]{12,64}", item) for item in ids):
            raise ValueError("Sandbox enumeration exceeded supported bounds")
        stats = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{json .}}", *ids],
            capture_output=True, check=True, timeout=10, text=True).stdout if ids else ""
        samples = []
        for line in stats.splitlines():
            item = json.loads(line)
            used, maximum = item["MemUsage"].split("/")
            samples.append({"sandboxId": hashlib.sha256(item["ID"].encode()).hexdigest()[:16],
                "threadHash": (item["Name"].removeprefix("lcsp-repository-sandbox-")
                    if re.fullmatch(r"lcsp-repository-sandbox-[a-f0-9]{24}", item["Name"]) else None),
                "memoryBytes": _docker_bytes(used), "memoryLimitBytes": _docker_bytes(maximum),
                "cpuCores": float(item["CPUPerc"].strip("%")) / 100})
        if len(samples) != len(ids):
            raise ValueError("Sandbox snapshot changed during sampling")
        result.update(sandboxMemoryBytes=sum(s["memoryBytes"] for s in samples),
            largestSandboxMemoryBytes=max((s["memoryBytes"] for s in samples), default=0),
            sandboxCpuCores=sum(s["cpuCores"] for s in samples), activeSandboxes=len(samples), sandboxSamples=samples)
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        pass
    result.update(brokerReady=None, brokerUnacknowledged=None, brokerOtherReady=None, brokerObservedAt=None,
                  brokerSource="RABBITMQ_MANAGEMENT")
    management_url = os.getenv("LCSP_ROOT_CAPACITY_RABBITMQ_MANAGEMENT_URL")
    if management_url:
        try:
            broker = urlsplit(os.environ["RABBITMQ_URL"])
            vhost = unquote(broker.path[1:]) if broker.path not in {"", "/"} else "/"
            prefix = os.getenv("LCSP_AGENT_RUNTIME_RABBITMQ_QUEUE_PREFIX", "lcsp.agent_runtime.boundary")
            queue = f"{prefix}.{ROOT_BOUNDARY}"
            response = httpx.get(f"{management_url.rstrip('/')}/api/queues/{quote(vhost, safe='')}",
                auth=(unquote(broker.username or ""), unquote(broker.password or "")), timeout=5)
            response.raise_for_status()
            queues = response.json()
            snapshot = next(item for item in queues if item.get("name") == queue)
            if type(snapshot.get("messages_ready")) is int and type(snapshot.get("messages_unacknowledged")) is int:
                result.update(brokerReady=snapshot["messages_ready"], brokerUnacknowledged=snapshot["messages_unacknowledged"],
                              brokerOtherReady=sum(item["messages_ready"] for item in queues if
                                  item.get("name", "").startswith(prefix + ".") and item["name"] != queue and ".retry." not in item["name"]),
                              brokerObservedAt=datetime.now(UTC).isoformat().replace("+00:00", "Z"))
        except (httpx.HTTPError, KeyError, ValueError, StopIteration, TypeError):
            pass
    with _metrics_lock:
        cutoff = time.time() - 60
        checkpoints = [item for item in _observations if item[0] >= cutoff]
        result.update(
            checkpointLatencyMs=max((item[1] for item in checkpoints), default=None),
            checkpointFailureRate=sum(item[2] for item in checkpoints) / len(checkpoints) if checkpoints else None,
            checkpointObservedAt=datetime.fromtimestamp(checkpoints[-1][0], UTC).isoformat().replace("+00:00", "Z") if checkpoints else None,
            provider429Count=sum(at >= cutoff for at in _provider_errors),
            budgetDenialCount=sum(at >= cutoff for at in _budget_denials),
        )
    return result


class RootCapacityClient:
    """Authenticated, incarnation-fenced API protocol for physical admission."""

    def __init__(self) -> None:
        """Business purpose: Bind runtime operations to a stable, identifiable host incarnation.

        Business rules:
        - Worker credentials and a non-zero 32-hex host machine identity are required before registration.
        - Host identity is read from LCSP_MACHINE_ID, LCSP_MACHINE_ID_PATH, or /etc/machine-id.
        Execution flow:
        1. Read private API configuration and resolve the host identity from environment or filesystem.
        2. Validate the 32-hex format, derive its opaque SHA-256 hash, and create this process's execution incarnation.
        Failure cases:
        - Missing credentials, unreadable, invalid format or zero-valued identity reject startup without claiming authority.
        Side effects:
        - Reads configuration/identity only; no HTTP request or durable mutation occurs.
        """
        base = os.environ.get("NESTJS_API_BASE_URL")
        key = os.environ.get("WORKER_API_KEY")
        if not base or not key:
            raise RuntimeError("Root capacity requires NESTJS_API_BASE_URL and WORKER_API_KEY")
        self._url = base.rstrip("/") + "/internal/assessment-root-capacity"
        self._key = key
        machine_id_raw = os.environ.get("LCSP_MACHINE_ID")
        if machine_id_raw:
            machine_id = machine_id_raw.strip().lower().encode("ascii")
        else:
            machine_id_path = Path(os.environ.get("LCSP_MACHINE_ID_PATH", "/etc/machine-id"))
            machine_id = machine_id_path.read_bytes().strip().lower()
        if len(machine_id) != 32 or not all(c in b"0123456789abcdef" for c in machine_id) or machine_id == b"0" * 32:
            raise RuntimeError("Root capacity requires a valid non-zero host machine identity")
        self.identity = {"hostId": hashlib.sha256(machine_id).hexdigest(),
            "incarnationId": str(uuid.uuid4())}

    def call(self, action: str, **payload) -> dict[str, Any]:
        """Business purpose: Transport one operational reservation/report with exact server authority.

        Business rules:
        - Worker credentials remain headers only and are never logged; API problem/transport failures fail closed.
        Execution flow:
        1. For registration/reconciliation, read a comparison version so a delayed request cannot undo newer ownership/slots.
        2. POST the typed identity-bound operation and validate the shared success envelope.
        Failure cases:
        - HTTP, malformed-envelope and network failures raise without admitting or freeing work locally.
        Side effects:
        - Performs the selected API operational operation; never calls a provider or writes legal decisions.
        """
        if action in {"register", "report"}:
            current = httpx.get(f"{self._url}/registration", headers={"x-worker-api-key": self._key}, timeout=20)
            current.raise_for_status()
            envelope = current.json()
            if not isinstance(envelope, dict) or envelope.get("ok") is not True or type(envelope.get("data", {}).get("version")) is not int:
                raise RuntimeError("Invalid Root registration API envelope")
            payload["expectedVersion"] = envelope["data"]["version"]
        response = httpx.post(f"{self._url}/{action}", json={**self.identity, **payload},
            headers={"x-worker-api-key": self._key}, timeout=20)
        response.raise_for_status()
        envelope = response.json()
        if not isinstance(envelope, dict) or envelope.get("ok") is not True or not isinstance(envelope.get("data"), dict):
            raise RuntimeError("Invalid Root capacity API envelope")
        return envelope["data"]
