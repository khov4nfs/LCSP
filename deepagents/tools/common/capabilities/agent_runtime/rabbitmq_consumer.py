"""RabbitMQ ingress for Deep Agent invocation boundaries."""

from __future__ import annotations

import json
import hashlib
import logging
import math
import os
import re
import signal
import uuid
from concurrent.futures import CancelledError, Future, ThreadPoolExecutor
from contextvars import copy_context
from dataclasses import dataclass, field
from functools import partial
from threading import BoundedSemaphore, Event, Lock, Timer, RLock
from time import monotonic
from typing import Any, Callable

import httpx
import pika

from middleware.failure_policy import is_terminal_boundary_error
from orchestration.agent_stream import install_agent_stream_log_handler

from tools.common.capabilities.platform.env import load_runtime_env
from tools.common.capabilities.platform.logging import suppress_langgraph_heartbeat_logs
from tools.common.capabilities.agent_runtime.boundary import NonRetryableAgentBoundaryError
from tools.common.capabilities.agent_runtime.invocation import (
    invocation_boundary_manifest,
    load_boundary,
    report_external_boundary_timeout,
)
from tools.common.capabilities.agent_runtime.agent_server_client import (
    DEFAULT_AGENT_SERVER_URL,
    dispatch_agent_runtime_event,
    reconcile_stale_agent_runs,
)
from tools.common.capabilities.platform.api_client import (
    WorkerApiClient,
    WorkerCallbackError,
)
from tools.common.capabilities.platform.config import load_config
from tools.common.capabilities.agent_runtime.root_capacity import RootCapacityUnavailable, RootCommandObsolete, ROOT_BOUNDARY

LOGGER = logging.getLogger("lcsp.agent_runtime.rabbitmq_consumer")
DEFAULT_EXCHANGE = "lcsp.events"
DEFAULT_QUEUE_PREFIX = "lcsp.agent_runtime.boundary"
DEFAULT_RECONNECT_DELAY_SECONDS = 2.0
DEFAULT_REQUEUE_DELAY_SECONDS = 2.0
ROOT_ADMISSION_REQUEUE_SECONDS = 15.0
# Bound persistent capacity polling without consuming the execution retry budget.
ROOT_CAPACITY_RETRY_DELAYS = (ROOT_ADMISSION_REQUEUE_SECONDS, 30.0, 60.0)
ROOT_CAPACITY_RETRY_HEADER = "lcsp-root-capacity-retry-step"
DEFAULT_FALLBACK_MAX_REDELIVERIES = 3
AGENT_RUNTIME_ATTEMPT_HEADER = "x-lcsp-agent-runtime-attempt"
DEFAULT_API_READY_TIMEOUT_SECONDS = 60.0
DEFAULT_API_READY_POLL_SECONDS = 0.5
DEFAULT_BOUNDARY_WORKERS = 2
DEFAULT_BROKER_ACK_TIMEOUT_SECONDS = 1800.0
DEFAULT_SETTLEMENT_MARGIN_SECONDS = 120.0
BOUNDARY_TIMEOUT_REASON = "AGENT_RUNTIME_BOUNDARY_TIMEOUT"
PROVIDER_TIMEOUT_REASON = "PROVIDER_TIMEOUT"
SANDBOX_FAILURE_REASON = "REPOSITORY_SANDBOX_FAILURE"
BOUNDARY_FAILURE_REASON = "AGENT_RUNTIME_BOUNDARY_FAILED"


class BoundaryCapacityUnavailable(RuntimeError):
    """The existing boundary workers still own all execution slots."""


class DuplicateRootDelivery(BoundaryCapacityUnavailable):
    """An identical Root delivery already owns a poller in this bounded executor."""


class BoundedBoundaryExecutor(ThreadPoolExecutor):
    """Bound submitted work across broker connections, including timed-out workers."""

    def __init__(self, max_workers: int, **kwargs: Any) -> None:
        super().__init__(max_workers=max_workers, **kwargs)
        self._slots = BoundedSemaphore(max_workers)
        self._submission_lock = RLock()
        self._root_submissions: set[bytes] = set()

    def submit(self, fn: Callable, /, *args: Any, **kwargs: Any) -> Future:
        """Business purpose: Bound independent boundary work without letting Root duplicates starve queued Assessments.

        Business rules:
        - A disconnected or timed-out delivery retains capacity until its actual work ends.
        - Each submission gets a separate Context so reused threads cannot retain delivery state.
        - An identical in-flight Root payload is durably deferred, freeing broker credit instead of occupying another poller.
        Execution flow:
        1. Reject duplicate in-flight Root payloads before reserving another worker.
        2. Reserve capacity without blocking the broker thread, submit isolated work, then release on completion.
        Failure cases:
        - Saturation raises BoundaryCapacityUnavailable; failed submission releases its reservation.
        Side effects:
        - Schedules bounded worker execution; performs no broker settlement or domain writes.
        """
        root_key = hashlib.sha256(args[2]).digest() if fn is _dispatch_delivery and len(args) >= 3 and args[0] == ROOT_BOUNDARY else None
        with self._submission_lock:
            if root_key is not None and root_key in self._root_submissions:
                raise DuplicateRootDelivery()
            if not self._slots.acquire(blocking=False):
                raise BoundaryCapacityUnavailable()
            if root_key is not None:
                self._root_submissions.add(root_key)
            try:
                future = super().submit(copy_context().run, fn, *args, **kwargs)
            except BaseException:
                self._submission_finished(root_key)
                raise
            future.add_done_callback(lambda _completed: self._submission_finished(root_key))
            return future

    def _submission_finished(self, root_key: bytes | None) -> None:
        """Business purpose: Make a worker and its duplicate guard available only after actual dispatch termination.

        Business rules:
        - A logical timeout or disconnected delivery cannot clear the owning Future's occupancy.
        Execution flow:
        1. Under the submission lock, remove the completed Root fingerprint and release one worker slot.
        Failure cases:
        - An unbalanced release raises; no timer or retry can manufacture available capacity.
        Side effects:
        - Updates only bounded executor bookkeeping; delivery-specific broker settlement remains separate.
        """
        with self._submission_lock:
            if root_key is not None:
                self._root_submissions.discard(root_key)
            self._slots.release()


class BoundaryExecutionTimeout(NonRetryableAgentBoundaryError):
    """Raised when a broker delivery exceeds its configured boundary deadline."""

    def __init__(self, timeout_seconds: float):
        super().__init__(
            f"Agent Runtime boundary exceeded {timeout_seconds:.1f}s deadline"
        )
        self.timeout_seconds = timeout_seconds






@dataclass(frozen=True)
class BoundaryBinding:
    """One RabbitMQ queue binding for one Agent Runtime boundary."""

    boundary_name: str
    source_event: str
    queue_name: str
    retry_delays_seconds: tuple[float, ...] = ()


@dataclass
class DeliverySettlementState:
    """Single-settlement guard for one RabbitMQ delivery."""

    settled: bool = False
    deadline: float | None = None
    timer: Timer | None = None
    lock: Lock = field(default_factory=Lock)


def boundary_bindings(
    queue_prefix: str = DEFAULT_QUEUE_PREFIX,
) -> tuple[BoundaryBinding, ...]:
    """Return queue bindings derived from the Agent Runtime boundary manifest."""
    bindings: list[BoundaryBinding] = []
    seen_queues: set[str] = set()

    for entry in invocation_boundary_manifest():
        boundary_name = _required_manifest_text(entry, "name")
        source_event = _required_manifest_text(entry, "source_event")
        queue_name = f"{queue_prefix}.{boundary_name}"
        if queue_name in seen_queues:
            raise RuntimeError(f"duplicate Agent Runtime queue: {queue_name}")
        seen_queues.add(queue_name)
        bindings.append(
            BoundaryBinding(
                boundary_name=boundary_name,
                source_event=source_event,
                queue_name=queue_name,
                retry_delays_seconds=_optional_retry_delays(entry),
            )
        )

    return tuple(bindings)


def run_consumer() -> None:
    """Business purpose: Dispatch independent Assessments within the process's worker capacity.

    Business rules:
    - Broker credit and executor admission bound outstanding work; API leases retain execution authority.
    - Complete capability recovery against a ready API before opening the broker. Retry a temporary connection refusal within the existing startup window.
    - Reconnects reuse the same admission bound and old deliveries keep their original channel identity.
    Execution flow:
    1. Resolve capacity and dependencies and register shutdown handling.
    2. Wait for the API and reconcile interrupted billing callbacks from durable recovery records.
    3. Reconcile native runs, then consume RabbitMQ deliveries; attempt telemetry is acknowledged directly by the API.
    Failure cases:
    - Legacy SQLite backend selection, expired readiness, rejected recovery, missing worker client, or invalid capacity aborts startup before broker connection.
    - Connection loss or shutdown requeues unsettled deliveries.
    Side effects:
    - Starts background workers and broker consumers; recovers leaked in-flight capability envelopes on startup.
    """
    load_runtime_env()
    # Why: A container-local journal cannot restore an unresolved paid call after worker replacement.
    # How: Reject either legacy backend switch before constructing clients, recovery stores, or broker connections.
    # Invariant: Isolated tests can still instantiate SQLite adapters directly; the worker runtime uses NestJS.
    if os.environ.get("WORKER_RECOVERY_BACKEND") == "SQLITE" or os.environ.get("USAGE_TELEMETRY_BACKEND") == "SQLITE":
        raise RuntimeError("SQLite backends are disabled in the worker runtime")
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    install_agent_stream_log_handler()
    suppress_langgraph_heartbeat_logs()

    usage_client = _worker_client_or_none()
    if usage_client is None:
        raise RuntimeError("Worker API client unavailable: cannot run startup capability recovery")

    rabbitmq_url = os.getenv("RABBITMQ_URL")
    if not rabbitmq_url:
        raise RuntimeError("Missing required env var: RABBITMQ_URL")

    exchange = os.getenv("RABBITMQ_EXCHANGE", DEFAULT_EXCHANGE)
    queue_prefix = os.getenv("LCSP_AGENT_RUNTIME_RABBITMQ_QUEUE_PREFIX", DEFAULT_QUEUE_PREFIX)
    worker_count = _executor_worker_count()
    prefetch_count = _prefetch_count(worker_count)
    LOGGER.info("Agent Runtime capacity workers=%s prefetch=%s channel_inflight_cap=%s",
                worker_count, prefetch_count, worker_count)
    requeue_on_error = _read_bool("LCSP_AGENT_RUNTIME_RABBITMQ_REQUEUE_ON_ERROR", True)
    reconnect_delay_seconds = float(
        os.getenv(
            "LCSP_AGENT_RUNTIME_RABBITMQ_RECONNECT_DELAY_SECONDS",
            str(DEFAULT_RECONNECT_DELAY_SECONDS),
        )
    )
    requeue_delay_seconds = float(
        os.getenv(
            "LCSP_AGENT_RUNTIME_RABBITMQ_REQUEUE_DELAY_SECONDS",
            str(DEFAULT_REQUEUE_DELAY_SECONDS),
        )
    )
    fallback_max_redeliveries = int(
        os.getenv(
            "LCSP_AGENT_RUNTIME_RABBITMQ_FALLBACK_MAX_REDELIVERIES",
            str(DEFAULT_FALLBACK_MAX_REDELIVERIES),
        )
    )
    api_base_url = os.getenv("NESTJS_API_BASE_URL")
    api_ready_timeout_seconds = float(
        os.getenv(
            "LCSP_AGENT_RUNTIME_API_READY_TIMEOUT_SECONDS",
            str(DEFAULT_API_READY_TIMEOUT_SECONDS),
        )
    )
    bindings = boundary_bindings(queue_prefix)

    stopping = Event()
    active_connection: pika.BlockingConnection | None = None
    active_channel: Any | None = None

    def stop(_signum: int, _frame: object) -> None:
        if stopping.is_set():
            return
        stopping.set()
        LOGGER.info("Stopping Agent Runtime RabbitMQ consumer")
        if (
            active_connection is not None
            and active_connection.is_open
            and active_channel is not None
            and active_channel.is_open
        ):
            try:
                active_connection.add_callback_threadsafe(
                    active_channel.stop_consuming
                )
            except pika.exceptions.AMQPError:
                LOGGER.debug("RabbitMQ connection closed during shutdown")

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    # Nest watch can close its listener again after a successful health check.
    # Recheck readiness only for connect failures. Recovery replays the same durable capability, never a model call.
    from middleware.capability_recovery import sweep_and_recover_capabilities_on_startup

    recovery_deadline = monotonic() + max(api_ready_timeout_seconds, 0)
    while True:
        _wait_for_api_ready(
            api_base_url=api_base_url,
            timeout_seconds=recovery_deadline - monotonic(),
            stopping=stopping,
        )
        if stopping.is_set():
            return
        try:
            sweep_and_recover_capabilities_on_startup(usage_client)
            break
        except WorkerCallbackError as error:
            remaining = recovery_deadline - monotonic()
            if not isinstance(error.__cause__, httpx.ConnectError) or remaining <= 0:
                raise
            LOGGER.warning("Nest API disconnected during startup capability recovery; waiting for readiness")
            if stopping.wait(min(DEFAULT_API_READY_POLL_SECONDS, remaining)):
                return
            if monotonic() >= recovery_deadline:
                raise
    if stopping.is_set():
        return

    _reconcile_local_agent_server_stale_runs(
        timeout_seconds=api_ready_timeout_seconds,
        stopping=stopping,
    )
    if stopping.is_set():
        return

    with BoundedBoundaryExecutor(
        max_workers=worker_count,
        thread_name_prefix="lcsp-agent-runtime-boundary",
    ) as executor:
        while not stopping.is_set():
            connection: pika.BlockingConnection | None = None
            channel: Any | None = None
            try:
                connection = pika.BlockingConnection(
                    pika.URLParameters(rabbitmq_url)
                )
                channel = connection.channel()
                active_connection = connection
                active_channel = channel
                _configure_channel(
                    connection=connection,
                    channel=channel,
                    executor=executor,
                    exchange=exchange,
                    bindings=bindings,
                    prefetch_count=prefetch_count,
                    worker_count=worker_count,
                    requeue_on_error=requeue_on_error,
                    requeue_delay_seconds=requeue_delay_seconds,
                    fallback_max_redeliveries=fallback_max_redeliveries,
                )
                LOGGER.info("Starting Agent Runtime RabbitMQ consumer")
                channel.start_consuming()
            except (pika.exceptions.AMQPError, OSError):
                if not stopping.is_set():
                    LOGGER.exception(
                        "Agent Runtime RabbitMQ connection lost; reconnecting in %.1fs",
                        reconnect_delay_seconds,
                    )
            finally:
                active_channel = None
                active_connection = None
                try:
                    if channel is not None and channel.is_open:
                        channel.close()
                    if connection is not None and connection.is_open:
                        connection.close()
                except pika.exceptions.AMQPError:
                    LOGGER.debug("RabbitMQ transport already closed")

            if not stopping.is_set():
                stopping.wait(reconnect_delay_seconds)


def _wait_for_api_ready(
    *,
    api_base_url: str | None,
    timeout_seconds: float,
    stopping: Event,
) -> None:
    """Block RabbitMQ consumption until the Nest API can accept callbacks."""
    if not api_base_url:
        return

    health_url = f"{api_base_url.rstrip('/')}/health"
    deadline = monotonic() + max(timeout_seconds, 0)
    last_error: str | None = None

    while not stopping.is_set():
        try:
            response = httpx.get(health_url, timeout=2.0)
            if response.status_code == 200:
                return
            last_error = f"HTTP {response.status_code}"
        except httpx.HTTPError as error:
            last_error = error.__class__.__name__

        if monotonic() >= deadline:
            raise RuntimeError(
                "Nest API was not ready before starting Agent Runtime "
                f"RabbitMQ consumer: {health_url} ({last_error})"
            )

        stopping.wait(DEFAULT_API_READY_POLL_SECONDS)


def _reconcile_local_agent_server_stale_runs(
    *,
    timeout_seconds: float,
    stopping: Event,
) -> None:
    """Clear eligible stale Agent Server runs before RabbitMQ delivery begins.

    Business purpose: Reconcile persisted busy runs that predate the current Agent Server process so local runtime delivery does not inherit stale work.

    Business rules:
    - Reconciliation defaults on only outside production for URLs beginning http://127.0.0.1: or http://localhost:; the explicit environment setting can override that default.
    - Production Agent Server restores durable runs itself, so stale-run reconciliation must remain disabled there unless an operator explicitly overrides it.
    - A run is reconciled only after the Agent Server reports ready, and the lower-level reconciler uses its process-start cutoff.

    Execution flow:
    1. Resolve server URL, runtime mode, and the default/overridden reconciliation setting.
    2. Return without work when reconciliation is disabled.
    3. Poll `/ok` until the server is ready, shutdown is requested, or the readiness deadline expires.
    4. Reconcile eligible stale runs and log a warning when any run was interrupted.

    Failure cases:
    - Failure to become ready by the deadline raises RuntimeError with the server and last observed failure; shutdown stops the loop without raising.
    - HTTP/network and reconciliation exceptions are retried while the readiness deadline remains and shutdown has not been requested.

    Side effects:
    - Performs readiness HTTP requests and may interrupt stale LangGraph runs through `reconcile_stale_agent_runs`; it does not update customer assessment decisions.
    """
    server_url = os.getenv("LCSP_AGENT_SERVER_URL", DEFAULT_AGENT_SERVER_URL).rstrip("/")
    production = (
        os.getenv("LCSP_AGENT_RUNTIME_MODE", "").strip().lower() == "production"
        or os.getenv("NODE_ENV", "").strip().lower() == "production"
    )
    # The production server restores durable runs itself; dev reconciliation would interrupt them.
    default_enabled = not production and server_url.startswith(("http://127.0.0.1:", "http://localhost:"))
    if not _read_bool(
        "LCSP_AGENT_RUNTIME_RECONCILE_STALE_RUNS",
        default_enabled,
    ):
        return

    deadline = monotonic() + max(timeout_seconds, 0)
    last_error: str | None = None
    while not stopping.is_set():
        try:
            response = httpx.get(f"{server_url}/ok", timeout=2.0)
            if response.status_code == 200:
                cancelled = reconcile_stale_agent_runs(server_url=server_url)
                if cancelled:
                    LOGGER.warning(
                        "Interrupted %s stale Agent Server run(s) from a previous local process",
                        cancelled,
                    )
                return
            last_error = f"HTTP {response.status_code}"
        except Exception as error:
            last_error = error.__class__.__name__

        if monotonic() >= deadline:
            raise RuntimeError(
                "Agent Server was not ready for stale-run reconciliation before "
                f"starting RabbitMQ consumption: {server_url} ({last_error})"
            )
        stopping.wait(DEFAULT_API_READY_POLL_SECONDS)


def _configure_channel(
    *,
    connection: pika.BlockingConnection,
    channel: Any,
    executor: ThreadPoolExecutor,
    exchange: str,
    bindings: tuple[BoundaryBinding, ...],
    prefetch_count: int,
    worker_count: int,
    requeue_on_error: bool,
    requeue_delay_seconds: float,
    fallback_max_redeliveries: int,
) -> None:
    """Business purpose: Give each boundary bounded broker credit and durable redelivery.

    Business rules:
    - Per-consumer prefetch remains configurable; shared channel credit cannot exceed worker capacity.
    - Saturated submissions use broker delay queues without spending a failure retry attempt.
    Execution flow:
    1. Configure both credit bounds, declare queues and register delivery callbacks.
    Failure cases:
    - Broker setup failures propagate before consumption; durable messages remain broker-owned.
    Side effects:
    - Declares broker topology and consumer subscriptions; starts no Root itself.
    """
    channel.exchange_declare(
        exchange=exchange,
        exchange_type="topic",
        durable=True,
    )
    channel.basic_qos(prefetch_count=prefetch_count)
    channel.basic_qos(prefetch_count=worker_count, global_qos=True)
    channel.confirm_delivery()

    for binding in bindings:
        retry_delays_seconds = _effective_retry_delays(
            binding.retry_delays_seconds,
            fallback_delay_seconds=requeue_delay_seconds,
            fallback_max_redeliveries=fallback_max_redeliveries,
        )
        channel.queue_declare(queue=binding.queue_name, durable=True)
        for retry_delay_seconds in sorted({DEFAULT_REQUEUE_DELAY_SECONDS, *ROOT_CAPACITY_RETRY_DELAYS, *retry_delays_seconds}):
            channel.queue_declare(
                queue=_retry_queue_name(binding.queue_name, retry_delay_seconds),
                durable=True,
                arguments={
                    "x-message-ttl": _delay_milliseconds(retry_delay_seconds),
                    "x-dead-letter-exchange": "",
                    "x-dead-letter-routing-key": binding.queue_name,
                },
            )
        channel.queue_bind(
            exchange=exchange,
            queue=binding.queue_name,
            routing_key=binding.source_event,
        )
        channel.basic_consume(
            queue=binding.queue_name,
            on_message_callback=_delivery_handler(
                binding.boundary_name,
                connection=connection,
                executor=executor,
                queue_name=binding.queue_name,
                requeue_on_error=requeue_on_error,
                retry_delays_seconds=retry_delays_seconds,
                timeout_seconds=_boundary_timeout_seconds(binding.boundary_name),
            ),
        )
        LOGGER.info(
            "Bound Agent Runtime boundary queue=%s routing_key=%s boundary=%s retry_delays=%s",
            binding.queue_name,
            binding.source_event,
            binding.boundary_name,
            retry_delays_seconds,
        )


def _delivery_handler(
    boundary_name: str,
    *,
    connection: pika.BlockingConnection,
    executor: ThreadPoolExecutor,
    queue_name: str | None = None,
    requeue_on_error: bool,
    retry_delays_seconds: tuple[float, ...] = (),
    timeout_seconds: float | None = None,
) -> Callable[[Any, Any, Any, bytes], None]:
    """Business purpose: Bind one boundary's deliveries to isolated execution and settlement.

    Business rules:
    - Submission never blocks broker I/O; a saturated executor defers work durably.
    Execution flow:
    1. Return a callback that submits work and attaches delivery-local timeout and completion guards.
    Failure cases:
    - Failed capacity publication requeues the original delivery without executing it.
    Side effects:
    - The returned callback schedules workers and broker settlement; construction is pure.
    """
    def handle_delivery(
        channel: Any,
        method: Any,
        properties: Any,
        body: bytes,
    ) -> None:
        """Business purpose: Admit or defer this delivery without blocking other Assessments.

        Business rules:
        - ACK only completed execution or confirmed durable deferral; retain one settlement guard per delivery.
        Execution flow:
        1. Submit work, or defer at capacity; attach the execution's timeout and completion callbacks.
        Failure cases:
        - Saturation preserves the original failure-attempt count; failed deferral requeues the delivery.
        Side effects:
        - May publish delayed work or schedule delivery-local ACK/NACK on the original connection.
        """
        settlement_state = DeliverySettlementState(
            deadline=monotonic() + timeout_seconds if timeout_seconds else None
        )
        try:
            future = executor.submit(
                _dispatch_delivery,
                boundary_name,
                properties,
                body,
                timeout_seconds,
                settlement_state,
            )
        except BoundaryCapacityUnavailable as error:
            delay = ROOT_ADMISSION_REQUEUE_SECONDS if isinstance(error, DuplicateRootDelivery) else DEFAULT_REQUEUE_DELAY_SECONDS
            confirmed = _publish_retry_delivery(
                channel=channel,
                retry_queue=_retry_queue_name(queue_name or boundary_name, delay),
                properties=properties,
                body=body,
                attempt=_delivery_attempt(properties),
            )
            if confirmed:
                channel.basic_ack(delivery_tag=method.delivery_tag)
            else:
                channel.basic_nack(delivery_tag=method.delivery_tag, requeue=True)
            return
        if timeout_seconds is not None and timeout_seconds > 0:
            timer = Timer(
                timeout_seconds,
                lambda: _schedule_delivery_timeout_settlement(
                    state=settlement_state,
                    future=future,
                    connection=connection,
                    channel=channel,
                    delivery_tag=method.delivery_tag,
                    routing_key=getattr(method, "routing_key", ""),
                    queue_name=queue_name or boundary_name,
                    boundary_name=boundary_name,
                    properties=properties,
                    body=body,
                    requeue_on_error=requeue_on_error,
                    retry_delays_seconds=retry_delays_seconds,
                    timeout_seconds=timeout_seconds,
                ),
            )
            timer.daemon = True
            settlement_state.timer = timer
            timer.start()
        future.add_done_callback(
            lambda completed: _schedule_delivery_settlement_once(
                state=settlement_state,
                connection=connection,
                channel=channel,
                delivery_tag=method.delivery_tag,
                routing_key=getattr(method, "routing_key", ""),
                queue_name=queue_name or boundary_name,
                boundary_name=boundary_name,
                properties=properties,
                body=body,
                requeue_on_error=requeue_on_error,
                retry_delays_seconds=retry_delays_seconds,
                completed=completed,
            )
        )

    return handle_delivery


def _dispatch_delivery(
    boundary_name: str,
    properties: Any,
    body: bytes,
    timeout_seconds: float | None = None,
    settlement_state: DeliverySettlementState | None = None,
) -> None:
    """Business purpose: Dispatch this durable command or harmlessly settle an obsolete duplicate.

    Business rules:
    - A settled/timed-out delivery cannot start work; obsolete canonical commands invoke no Root or model.
    Execution flow:
    1. Validate delivery lifetime and decode its frozen command/correlation identity.
    2. Dispatch through bounded native admission, preserving capacity refusal for durable deferral.
    Failure cases:
    - Expired work raises timeout; typed obsolete commands return without execution; other failures preserve policy.
    Side effects:
    - May dispatch one native request; broker ACK/NACK stays with the original connection-thread settlement.
    """
    message = _decode_message(body)
    correlation_id = _correlation_id(
        message,
        getattr(properties, "headers", None),
        boundary_name,
    )
    payload_has_correlation = any(
        isinstance(message.get(key), str)
        and bool(message.get(key))
        and message.get(key) == message.get(key).strip()
        and len(message.get(key)) <= 256
        and all(0x21 <= ord(character) <= 0x7E for character in message.get(key))
        for key in ("correlationId", "correlation_id")
    )
    headers = getattr(properties, "headers", None)
    header_value = (headers or {}).get("x-correlation-id")
    header_has_correlation = (
        isinstance(header_value, str)
        and bool(header_value)
        and header_value == header_value.strip()
        and len(header_value) <= 256
        and all(0x21 <= ord(character) <= 0x7E for character in header_value)
    )
    if not payload_has_correlation and not header_has_correlation:
        # Persist the minted fallback on the delivery itself. Retry republishing and timeout
        # reporting reuse these properties, so one command cannot fracture into new traces.
        if properties is not None:
            persisted_headers = dict(headers or {})
            persisted_headers["x-correlation-id"] = correlation_id
            properties.headers = persisted_headers
    if settlement_state is not None and _delivery_already_settled(settlement_state):
        # Resolve and persist trace identity before aborting queued work so timeout
        # telemetry cannot mint a second fallback for the same delivery.
        raise BoundaryExecutionTimeout(timeout_seconds or 0.0)
    if settlement_state is not None and settlement_state.deadline is not None:
        timeout_seconds = settlement_state.deadline - monotonic()
        if timeout_seconds <= 0 or _delivery_already_settled(settlement_state):
            raise BoundaryExecutionTimeout(0.0)
    try:
        dispatch_agent_runtime_event(
            boundary_name, message, correlation_id, timeout_seconds=timeout_seconds,
        )
    except RootCommandObsolete:
        return




def _notify_boundary_timeout(*, boundary_name: str, properties: Any | None,
    body: bytes, reason_code: str, summary: str, timeout_seconds: float | None = None) -> None:
    if reason_code != BOUNDARY_TIMEOUT_REASON:
        return
    try:
        message = _decode_message(body)
        report_external_boundary_timeout(boundary_name, message,
            _correlation_id(message, getattr(properties, "headers", None), boundary_name), reason_code)
    except Exception:
        LOGGER.warning("Agent Runtime deadline stream report failed boundary=%s", boundary_name)


def _worker_client_or_none() -> WorkerApiClient | None:
    try:
        config = load_config()
    except Exception:
        return None
    return WorkerApiClient(config.nestjs_api_base_url, config.worker_api_key)


def _message_text(message: dict[str, Any], *keys: str) -> str | None:
    for key in keys:
        value = message.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _delivery_failure_reason_code(error: BaseException) -> str:
    if isinstance(error, BoundaryExecutionTimeout):
        return BOUNDARY_TIMEOUT_REASON
    error_names = {type(error).__name__}
    remote_error_type = getattr(error, "remote_error_type", None)
    if isinstance(remote_error_type, str) and remote_error_type:
        error_names.add(remote_error_type)
    if error_names & {"AgentRuntimeBoundaryTimeout", "AgentServerRunTimeout"}:
        return BOUNDARY_TIMEOUT_REASON
    cause = getattr(error, "__cause__", None)
    if cause is not None:
        error_names.add(type(cause).__name__)
    joined = " ".join((*error_names, str(error))).upper()
    if "TIMEOUT" in joined:
        return PROVIDER_TIMEOUT_REASON
    if "SANDBOX" in joined or "HYDRATION" in joined:
        return SANDBOX_FAILURE_REASON
    return BOUNDARY_FAILURE_REASON


def _schedule_delivery_settlement(
    *,
    connection: pika.BlockingConnection,
    channel: Any,
    delivery_tag: Any,
    routing_key: str,
    queue_name: str,
    boundary_name: str,
    properties: Any,
    body: bytes,
    requeue_on_error: bool,
    retry_delays_seconds: tuple[float, ...],
    completed: Future[None],
) -> None:
    try:
        connection.add_callback_threadsafe(
            partial(
                _settle_delivery,
                channel=channel,
                delivery_tag=delivery_tag,
                routing_key=routing_key,
                queue_name=queue_name,
                boundary_name=boundary_name,
                properties=properties,
                body=body,
                requeue_on_error=requeue_on_error,
                retry_delays_seconds=retry_delays_seconds,
                completed=completed,
            )
        )
    except pika.exceptions.AMQPError:
        LOGGER.warning(
            "RabbitMQ connection closed before delivery settlement "
            "boundary=%s routing_key=%s",
            boundary_name,
            routing_key,
        )


def _schedule_delivery_settlement_once(
    *,
    state: DeliverySettlementState,
    connection: pika.BlockingConnection,
    channel: Any,
    delivery_tag: Any,
    routing_key: str,
    queue_name: str,
    boundary_name: str,
    properties: Any,
    body: bytes,
    requeue_on_error: bool,
    retry_delays_seconds: tuple[float, ...],
    completed: Future[None],
) -> None:
    with state.lock:
        if state.settled:
            return
        state.settled = True
        if state.timer is not None:
            state.timer.cancel()
            state.timer = None
    _schedule_delivery_settlement(
        connection=connection,
        channel=channel,
        delivery_tag=delivery_tag,
        routing_key=routing_key,
        queue_name=queue_name,
        boundary_name=boundary_name,
        properties=properties,
        body=body,
        requeue_on_error=requeue_on_error,
        retry_delays_seconds=retry_delays_seconds,
        completed=completed,
    )


def _schedule_delivery_timeout_settlement(
    *,
    state: DeliverySettlementState,
    future: Future[None] | None = None,
    connection: pika.BlockingConnection,
    channel: Any,
    delivery_tag: Any,
    routing_key: str,
    queue_name: str,
    boundary_name: str,
    properties: Any,
    body: bytes,
    requeue_on_error: bool,
    retry_delays_seconds: tuple[float, ...],
    timeout_seconds: float,
) -> None:
    with state.lock:
        if state.settled:
            return
        state.settled = True
        state.timer = None
    if future is not None:
        future.cancel()
    error = BoundaryExecutionTimeout(timeout_seconds)
    completed: Future[None] = Future()
    completed.set_exception(error)
    _schedule_delivery_settlement(
        connection=connection,
        channel=channel,
        delivery_tag=delivery_tag,
        routing_key=routing_key,
        queue_name=queue_name,
        boundary_name=boundary_name,
        properties=properties,
        body=body,
        requeue_on_error=requeue_on_error,
        retry_delays_seconds=retry_delays_seconds,
        completed=completed,
    )


def _delivery_already_settled(state: DeliverySettlementState) -> bool:
    with state.lock:
        return state.settled


def _settle_delivery(
    *,
    channel: Any,
    delivery_tag: Any,
    routing_key: str,
    queue_name: str = "",
    boundary_name: str = "",
    properties: Any | None = None,
    body: bytes = b"",
    requeue_on_error: bool = True,
    retry_delays_seconds: tuple[float, ...] = (),
    completed: Future[None] | None = None,
) -> None:
    """Business purpose: Settle only this delivery on its original RabbitMQ connection thread.

    Business rules:
    - Global capacity refusal uses confirmed durable, capped backoff without incrementing failure attempts.
    - Successful dispatch ACKs only after terminal execution; errors retain established bounded retry handling.
    Execution flow:
    1. Verify the original channel, then ACK completed work or confirmed admission deferral.
    2. Otherwise apply durable retry/backoff or terminal failure notification and NACK.
    Failure cases:
    - Failed publication requeues the original; closed connections leave broker redelivery authority intact.
    Side effects:
    - Delivery-specific broker settlement/publication and established failure callbacks only.
    """
    if not channel.is_open:
        LOGGER.warning(
            "RabbitMQ channel closed before delivery settlement "
            "boundary=%s routing_key=%s",
            boundary_name,
            routing_key,
        )
        return

    error = _delivery_error(completed) if completed is not None else None

    try:
        if error is None:
            channel.basic_ack(delivery_tag=delivery_tag)
            return

        if isinstance(error, RootCapacityUnavailable):
            # Carry the delay across broker deliveries and worker restarts while
            # leaving execution attempts and the original message intact.
            headers = getattr(properties, "headers", None) or {}
            step = headers.get(ROOT_CAPACITY_RETRY_HEADER)
            last_step = len(ROOT_CAPACITY_RETRY_DELAYS) - 1
            step = min(max(step, 0), last_step) if type(step) is int else 0
            confirmed = _publish_retry_delivery(
                channel=channel,
                retry_queue=_retry_queue_name(queue_name, ROOT_CAPACITY_RETRY_DELAYS[step]),
                properties=properties, body=body, attempt=_delivery_attempt(properties),
                capacity_retry_step=min(step + 1, last_step),
            )
            if confirmed:
                channel.basic_ack(delivery_tag=delivery_tag)
            else:
                channel.basic_nack(delivery_tag=delivery_tag, requeue=True)
            return


        LOGGER.error(
            "Agent Runtime boundary dispatch failed boundary=%s routing_key=%s",
            boundary_name,
            routing_key,
            exc_info=(type(error), error, error.__traceback__),
        )
        retryable = (
            requeue_on_error
            and not isinstance(error, NonRetryableAgentBoundaryError)
            and not is_terminal_boundary_error(error)
        )
        current_attempt = _delivery_attempt(properties)
        max_attempts = len(retry_delays_seconds)
        if retryable and current_attempt < max_attempts:
            next_attempt = current_attempt + 1
            retry_delay_seconds = retry_delays_seconds[current_attempt]
            retry_queue = _retry_queue_name(queue_name, retry_delay_seconds)
            LOGGER.warning(
                "Agent Runtime boundary retry scheduled boundary=%s routing_key=%s "
                "correlation_id=%s attempt=%s max_attempts=%s delay_seconds=%s "
                "exception_type=%s",
                boundary_name,
                routing_key,
                _property_value(properties, "correlation_id"),
                next_attempt,
                max_attempts,
                retry_delay_seconds,
                type(error).__name__,
            )
            if _publish_retry_delivery(
                channel=channel,
                retry_queue=retry_queue,
                properties=properties,
                body=body,
                attempt=next_attempt,
            ):
                channel.basic_ack(delivery_tag=delivery_tag)
            else:
                channel.basic_nack(delivery_tag=delivery_tag, requeue=True)
            return

        if retryable:
            LOGGER.error(
                "Agent Runtime boundary retry exhausted boundary=%s routing_key=%s "
                "correlation_id=%s attempt=%s max_attempts=%s exception_type=%s",
                boundary_name,
                routing_key,
                _property_value(properties, "correlation_id"),
                current_attempt,
                max_attempts,
                type(error).__name__,
            )

        timeout_seconds = (
            error.timeout_seconds
            if isinstance(error, BoundaryExecutionTimeout)
            else None
        )
        _notify_boundary_timeout(
            boundary_name=boundary_name,
            properties=properties,
            body=body,
            reason_code=_delivery_failure_reason_code(error),
            summary=(
                "Agent Runtime boundary timed out"
                if isinstance(error, BoundaryExecutionTimeout)
                else "Agent Runtime boundary failed"
            ),
            timeout_seconds=timeout_seconds,
        )
        channel.basic_nack(delivery_tag=delivery_tag, requeue=False)
    except pika.exceptions.AMQPError:
        LOGGER.warning(
            "RabbitMQ channel closed while settling delivery "
            "boundary=%s routing_key=%s",
            boundary_name,
            routing_key,
        )


def _delivery_error(completed: Future[None]) -> BaseException | None:
    try:
        return completed.exception()
    except CancelledError:
        return CancelledError()


def _decode_message(body: bytes) -> dict[str, Any]:
    value = json.loads(body.decode("utf-8"))
    if not isinstance(value, dict):
        raise ValueError("RabbitMQ Agent Runtime message must be a JSON object")
    return value


def _correlation_id(
    message: dict[str, Any],
    headers: dict[str, Any] | None,
    boundary_name: str,
) -> str:
    """Business purpose: Resolve one trace identity for an incoming agent-runtime delivery.

    Business rules:
    - Prefer the producer-owned payload identity, then the broker header identity.
    - A delivery without either identity receives a unique local fallback and never shares a boundary-wide trace.

    Execution flow:
    1. Read a non-empty payload correlation field.
    2. Otherwise read a non-empty `x-correlation-id` header.
    3. Otherwise mint one fallback identity for this delivery.

    Failure cases:
    - Missing or non-string correlation values are treated as absent instead of propagated.

    Side effects:
    - The fallback path generates a UUID; it does not mutate the message or broker headers.
    """
    for payload_key in ("correlationId", "correlation_id"):
        payload_value = message.get(payload_key)
        if (
            isinstance(payload_value, str)
            and payload_value
            and payload_value == payload_value.strip()
            and len(payload_value) <= 256
            and all(0x21 <= ord(character) <= 0x7E for character in payload_value)
        ):
            return payload_value
    header_value = (headers or {}).get("x-correlation-id")
    if (
        isinstance(header_value, str)
        and header_value
        and header_value == header_value.strip()
        and len(header_value) <= 256
        and all(0x21 <= ord(character) <= 0x7E for character in header_value)
    ):
        return header_value
    # A constant fallback merges unrelated commands into one trace. Keep the boundary
    # label for diagnostics while giving each otherwise-unidentified delivery isolation.
    return f"agent-runtime:{boundary_name}:{uuid.uuid4()}"



def _optional_retry_delays(entry: dict[str, Any]) -> tuple[float, ...]:
    raw = entry.get("retry_delays_seconds")
    if raw is None:
        target = entry.get("target")
        if isinstance(target, str) and target:
            return tuple(float(value) for value in load_boundary(target).retry_delays_seconds)
        return ()
    if not isinstance(raw, (list, tuple)):
        raise RuntimeError("Agent Runtime boundary manifest retry_delays_seconds must be a list")
    delays: list[float] = []
    for value in raw:
        delay = float(value)
        if delay < 0:
            raise RuntimeError("Agent Runtime boundary retry delay cannot be negative")
        delays.append(delay)
    return tuple(delays)


def _effective_retry_delays(
    retry_delays_seconds: tuple[float, ...],
    *,
    fallback_delay_seconds: float,
    fallback_max_redeliveries: int,
) -> tuple[float, ...]:
    if retry_delays_seconds:
        return retry_delays_seconds
    return tuple(max(fallback_delay_seconds, 0.0) for _ in range(max(fallback_max_redeliveries, 0)))


def _boundary_timeout_seconds(boundary_name: str) -> float | None:
    """Return the opt-in deadline for one boundary, or None for no deadline.

    Agent work is not time-bounded: how long a run takes depends on model
    reasoning, tool use and repository size, so no boundary has a default
    deadline and the broker's consumer timeout is disabled instead (see
    fogewise-dev-launchers). An operator can still opt in per boundary.
    """
    env_names = [
        "LCSP_AGENT_RUNTIME_BOUNDARY_TIMEOUT_"
        f"{_env_boundary_name(boundary_name)}_SECONDS",
    ]
    env_names.append("LCSP_AGENT_RUNTIME_BOUNDARY_TIMEOUT_SECONDS")
    env_name = next((name for name in env_names if os.getenv(name) is not None), None)
    if env_name is None:
        return None
    requested = _positive_float_env(env_name)
    ack_timeout = _positive_float_env(
        "LCSP_AGENT_RUNTIME_BROKER_ACK_TIMEOUT_SECONDS",
        DEFAULT_BROKER_ACK_TIMEOUT_SECONDS,
    )
    margin = _positive_float_env(
        "LCSP_AGENT_RUNTIME_SETTLEMENT_MARGIN_SECONDS",
        DEFAULT_SETTLEMENT_MARGIN_SECONDS,
    )
    if margin >= ack_timeout:
        raise RuntimeError("Settlement margin must be smaller than broker ACK timeout")
    effective = min(requested, ack_timeout - margin)
    if effective < requested:
        LOGGER.warning(
            "Boundary deadline capped before broker ACK timeout "
            "boundary=%s requested=%s effective=%s",
            boundary_name, requested, effective,
        )
    return effective


def _env_boundary_name(boundary_name: str) -> str:
    return re.sub(r"[^A-Za-z0-9]+", "_", boundary_name).strip("_").upper()


def _positive_float_env(name: str, default: float | None = None) -> float:
    raw = os.getenv(name)
    if raw is None:
        if default is None:
            raise RuntimeError(f"Missing required env var: {name}")
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise RuntimeError(f"Invalid numeric env var: {name}") from exc
    if not math.isfinite(value) or value <= 0:
        raise RuntimeError(f"{name} must be finite and > 0")
    return value


def _executor_worker_count() -> int:
    """Business purpose: Resolve the authoritative process execution cap.

    Business rules:
    - Broker prefetch never increases the configured worker count.
    Execution flow:
    1. Parse the worker override or use the two-worker default.
    Failure cases:
    - Capacity outside the supported 1..64 range or a non-integer rejects startup.
    Side effects:
    - Read-only environment lookup.
    """
    raw = os.getenv("LCSP_AGENT_RUNTIME_BOUNDARY_WORKERS")
    if raw is None:
        return DEFAULT_BOUNDARY_WORKERS
    try:
        configured = int(raw)
    except ValueError as exc:
        raise RuntimeError("LCSP_AGENT_RUNTIME_BOUNDARY_WORKERS must be an integer") from exc
    if not 1 <= configured <= 64:
        raise RuntimeError("LCSP_AGENT_RUNTIME_BOUNDARY_WORKERS must be between 1 and 64")
    return configured


def _prefetch_count(worker_count: int) -> int:
    """Business purpose: Match default broker delivery credit to execution capacity.

    Business rules:
    - Preserve positive prefetch overrides; shared channel credit still enforces the worker cap.
    Execution flow:
    1. Parse the broker override or use worker capacity.
    Failure cases:
    - Zero (unlimited), negative, non-integer or out-of-range credit rejects startup.
    Side effects:
    - Read-only environment lookup.
    """
    try:
        value = int(os.getenv("LCSP_AGENT_RUNTIME_RABBITMQ_PREFETCH", str(worker_count)))
    except ValueError as error:
        raise RuntimeError("LCSP_AGENT_RUNTIME_RABBITMQ_PREFETCH must be an integer") from error
    if not 1 <= value <= 65535:
        raise RuntimeError("LCSP_AGENT_RUNTIME_RABBITMQ_PREFETCH must be between 1 and 65535")
    return value


def _delay_milliseconds(delay_seconds: float) -> int:
    return max(int(delay_seconds * 1000), 1)


def _retry_queue_name(queue_name: str, delay_seconds: float) -> str:
    return f"{queue_name}.retry.{_delay_milliseconds(delay_seconds)}ms"


def _delivery_attempt(properties: Any | None) -> int:
    headers = getattr(properties, "headers", None) or {}
    try:
        return max(int(headers.get(AGENT_RUNTIME_ATTEMPT_HEADER, 0)), 0)
    except (TypeError, ValueError):
        return 0


def _property_value(properties: Any | None, name: str) -> Any:
    return getattr(properties, name, None) if properties is not None else None


def _retry_properties(
    properties: Any | None, attempt: int, capacity_retry_step: int | None = None,
) -> pika.BasicProperties:
    """Business purpose: Preserve the durable command and trace identity across retries.
    Business rules:
    - Capacity deferral and execution failure use independent counters.
    Execution flow: 1. Copy message headers and record the supplied retry state.
    2. Preserve message metadata and mark the retry persistent.
    Failure cases:
    - Broker serialization rejects values it cannot encode.
    Side effects:
    - Returns new message properties without touching the delivered message.
    """
    headers = dict(getattr(properties, "headers", None) or {})
    headers[AGENT_RUNTIME_ATTEMPT_HEADER] = attempt
    # Only capacity deferrals advance this independent counter.
    if capacity_retry_step is not None:
        headers[ROOT_CAPACITY_RETRY_HEADER] = capacity_retry_step
    preserved_names = (
        "content_type",
        "content_encoding",
        "priority",
        "correlation_id",
        "reply_to",
        "message_id",
        "timestamp",
        "type",
        "app_id",
    )
    kwargs = {"headers": headers, "delivery_mode": 2}
    for name in preserved_names:
        value = _property_value(properties, name)
        if value is not None:
            kwargs[name] = value
    return pika.BasicProperties(**kwargs)


def _publish_retry_delivery(
    *,
    channel: Any,
    retry_queue: str,
    properties: Any | None,
    body: bytes,
    attempt: int,
    capacity_retry_step: int | None = None,
) -> bool:
    """Business purpose: Preserve queued work until its delayed replacement is confirmed.
    Business rules:
    - A retry must target a declared queue and require broker confirmation.
    Execution flow: 1. Build persistent delivery properties. 2. Publish to the delay queue.
    Failure cases:
    - A refusal or AMQP error returns false so the caller retains the original.
    Side effects:
    - Publishes one delayed copy and leaves ACK/NACK to the caller.
    """
    try:
        result = channel.basic_publish(
            exchange="",
            routing_key=retry_queue,
            body=body,
            properties=_retry_properties(properties, attempt, capacity_retry_step),
            mandatory=True,
        )
    except pika.exceptions.AMQPError:
        LOGGER.exception(
            "Agent Runtime boundary retry publish failed retry_queue=%s attempt=%s",
            retry_queue,
            attempt,
        )
        return False
    return result is not False


def _required_manifest_text(entry: dict[str, str], key: str) -> str:
    value = entry.get(key)
    if not value:
        raise RuntimeError(f"Agent Runtime boundary manifest entry missing {key}")
    return value


def _read_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"Invalid boolean env var: {name}")


if __name__ == "__main__":
    run_consumer()
