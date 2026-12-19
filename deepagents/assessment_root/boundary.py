"""Consume ``command.assessment.root.requested.v1`` and run the assessment's one Root."""

from __future__ import annotations

import contextlib
import logging
import os
from functools import partial
from typing import Any, Callable
from langgraph.config import get_store

from assessment_root.client import AssessmentApiError, AssessmentRuntimeClient
from assessment_root.runner import run_assessment_root, NativeRootRecoveryRequired
from tools.common.capabilities.agent_runtime.boundary import (
    AgentBoundaryBase,
    NonRetryableAgentBoundaryError,
)
from tools.common.capabilities.platform.graph_runtime import checkpoint_database_url

ASSESSMENT_ROOT_COMMAND = "command.assessment.root.requested.v1"
ASSESSMENT_ROOT_BOUNDARY_SOURCE = "assessment.root-run"
# The API owns lease/duplicate semantics: a held lease means the Root is already running.
_LEASE_HELD = "ASSESSMENT_EXECUTION_LEASE_HELD"
_NOT_ACTIVE = "ASSESSMENT_NOT_ACTIVE"


def sandbox_backend_factory(
    claim: dict[str, Any],
    context: dict[str, Any],
):
    """Business purpose: Mount the Assessment's pinned source on its durable Root thread for native investigation.

    Business rules:
    - Hydrate only the API-issued snapshot/job/commit and immutable source prefix of every repository pinned to this Assessment and server-owned thread.
    - One pinned repository keeps the original sandbox layout; several repositories are mounted side by side, one directory per repository key.
    - Scope filtering preserves original source paths and excludes sibling projects before graph indexing.
    - Source and runtime identity metadata are read-only; writes are limited to the existing agent scratch subtree.
    - Graph lookup is an investigation aid bound to this same hydrated source, not legal authority.

    Execution flow:
    1. Resolve the thread sandbox and hydrate every pinned repository with source-view limitations.
    2. Launch optional Graphify warmup and ensure each historical V1 pre-scan profile is current.
    3. Return the read-only repository backend without exposing source to model context.

    Failure cases:
    - Missing or mismatched pins and hydration failures stop examination. Graph cache errors leave native source reads available.

    Side effects:
    - Hydrates the guarded source view and graph index; invokes no model or decision write.
    """
    from tools.common.capabilities.platform.graphify_index import (
        activate_graphify_index,
        warm_graphify_index,
    )
    from tools.common.capabilities.platform.repository_sandbox import (
        hydrate_repository_set,
        repository_pins_from_context,
        resolve_repository_thread_backend,
        RuntimeRepositoryFilesystemBackend,
    )

    thread_backend = resolve_repository_thread_backend(
        {"configurable": {"thread_id": claim["threadId"]}}
    )
    pins = repository_pins_from_context(context)
    # One pinned repository keeps the original sandbox layout; several are mounted side by side, one directory
    # per repository key, and every one of them is hydrated before the Root starts.
    layout = hydrate_repository_set(
        thread_backend,
        pins,
        assessment_id=context["assessmentId"],
    )
    # Graphify is optional retrieval. The thread source stays active even if
    # the optional index cannot launch, and both agent roles see the same pin.
    try:
        graph_receipt = warm_graphify_index(thread_backend, tuple(pin.key for pin in pins))
    except (RuntimeError, TimeoutError, OSError) as error:
        logging.getLogger(__name__).warning("Assessment Graphify warmup unavailable: %s", type(error).__name__)
        graph_receipt = None
    from tools.common.capabilities.platform.repository_scanner import (
        build_ai_inventory,
        ensure_repository_profile,
    )

    def repository_id_of(pin) -> str:
        # The primary repository keeps the identity the API recorded for it; the others fall back to their key.
        """Business purpose: Name a pinned repository the way the API recorded it, so cached profile artifacts are matched to the right repository.

        Business rules:
        - The primary repository keeps the identity the API context carries for it.
        - Every other repository falls back to its recorded id, its full name, or an assessment-scoped key.

        Execution flow:
        1. Compare the pin with the primary pin.
        2. Return the recorded identity or the fallback.

        Failure cases:
        - An unknown pin simply falls back to the assessment-scoped key; nothing is rejected here.

        Side effects:
        - Pure computation: it reads no sandbox state and writes nothing.
        """
        if pin is pins[0]:
            return context.get("repositoryId") or context.get("repositoryFullName") or context["assessmentId"]
        return pin.repository_id or pin.full_name or f"{context['assessmentId']}:{pin.key}"

    def runtime_path(pin, name: str) -> str:
        """Business purpose: Choose where a repository's runtime artifacts (profile) live in the sandbox.

        Business rules:
        - One repository keeps the original shared runtime directory.
        - Several repositories each get a directory named by their repository key, so artifacts never overwrite each other.

        Execution flow:
        1. Check the sandbox layout.
        2. Return the shared path or the per-repository path.

        Failure cases:
        - No failure path: the layout is already validated by hydration.

        Side effects:
        - Pure computation: it reads no sandbox state and writes nothing.
        """
        return f"/workspace/runtime/{pin.key}/{name}" if layout.multi else f"/workspace/runtime/{name}"

    # Capture the Phase-1 AI inventory from each hydrated repository profile so Phase-2 Gate
    # receives verified code-level capabilities (< 1ms in-memory projection) before evaluating rules.
    inventories: list[dict[str, Any]] = []
    for pin in pins:
        profile_arguments: dict[str, Any] = {}
        if layout.multi:
            profile_arguments = {
                "workspace_path": pin.root,
                "profile_path": runtime_path(pin, "repository_profile.json"),
            }
        profile = ensure_repository_profile(
            thread_backend,
            repository_id=repository_id_of(pin),
            commit_sha=pin.commit_sha,
            source_path_prefix=pin.source_path_prefix,
            **profile_arguments,
        )
        if isinstance(profile, dict):
            try:
                inventories.append(build_ai_inventory(profile))
            except Exception:
                pass
    repo_backend = RuntimeRepositoryFilesystemBackend(read_only_repository=True)
    if inventories:
        repo_backend.ai_inventory = inventories[0] if len(inventories) == 1 else {"repositories": inventories}
    return repo_backend, activate_graphify_index(graph_receipt, thread_backend, layout)


@contextlib.contextmanager
def postgres_checkpointer():
    """Business purpose: Persist the Root's canonical checkpoints with measured database health.

    Business rules:
    - Production HITL uses the existing PostgreSQL saver and unchanged native thread/ancestry.
    Execution flow:
    1. Resolve the shared checkpoint URL and open/setup the measured native saver.
    2. Yield it for the Root lifetime and close it after execution drains.
    Failure cases:
    - Missing persistence or saver failure prevents native execution; failures never count as healthy metrics.
    Side effects:
    - Opens native persistence and records aggregate operation timing without copying checkpoint contents.
    """
    # The same normalization the Agent Server applies: production shares Prisma's DATABASE_URL, whose
    # `?schema=public` query parameter libpq/psycopg rejects ("invalid URI query parameter").
    url = checkpoint_database_url(os.getenv("LANGGRAPH_CHECKPOINT_DATABASE_URL"))
    if not url:
        raise RuntimeError("LANGGRAPH_CHECKPOINT_DATABASE_URL is required for Assessment Root")
    from tools.common.capabilities.agent_runtime.root_capacity import MeasuredPostgresSaver

    from psycopg.conninfo import make_conninfo
    with MeasuredPostgresSaver.from_conn_string(make_conninfo(url, application_name="lcsp-assessment-root-checkpoint")) as saver:
        saver.setup()
        yield saver


class AssessmentRootBoundary(AgentBoundaryBase):
    """One queue message starts one Root execution; the API owns every state transition."""

    boundary_source = ASSESSMENT_ROOT_BOUNDARY_SOURCE
    source_event = ASSESSMENT_ROOT_COMMAND
    requires_rbac = False

    def __init__(self, config, rbac_client=None, client: Any | None = None, runner=None) -> None:
        super().__init__(config, rbac_client)
        # Production creates one client per boundary execution and binds the canonical
        # outbox trace at construction, so every tool call and heartbeat keeps that identity.
        self._client_factory = lambda correlation_id: client or AssessmentRuntimeClient(
            config.nestjs_api_base_url,
            config.worker_api_key,
            correlation_id=correlation_id,
        )
        self._runner = runner or run_assessment_root

    def handle(self, message: dict[str, Any], correlationId: str) -> dict[str, Any]:
        """Business purpose: Deliver one Root command through canonical API and checkpoint authority.

        Business rules:
        - Held/stale commands do not duplicate work; uncertain crash steps remain quarantined for explicit operator replay.
        - Legal decisions, paid admission and physical quiescence keep their existing independent guards.
        - Trusted process-local restrictions apply only to the exact audit command inside an admitted native scope.
        Execution flow:
        1. Validate Assessment identity and open the existing native saver/store.
        2. Execute or safely settle the Root; surface an operator-required recovery as terminal transport failure.
        Failure cases:
        - Invalid identity and unsafe recovery are non-retryable; transient API failures preserve durable retry.
        Side effects:
        - May execute the native Root and settle its API state; never creates another workflow authority.
        """
        assessment_id = message.get("assessmentId")
        if not isinstance(assessment_id, str) or not assessment_id.strip():
            # A malformed command can never become valid by redelivery.
            raise NonRetryableAgentBoundaryError("assessment root command has no assessmentId")
        try:
            with postgres_checkpointer() as saver:
                try:
                    store = get_store()
                except RuntimeError:
                    # Direct provider-free callers have no surrounding native runtime.
                    if os.getenv("LCSP_AGENT_RUNTIME_MODE") == "production":
                        raise
                    store = None
                from assessment_root.execution_policy import root_runner_options

                # The broker/invocation layer already resolved the canonical command
                # correlation ID; passing it through avoids starting a second Python trace.
                client = self._client_factory(correlationId)
                runner_options = {
                    "backend_factory": partial(
                        sandbox_backend_factory,
                    )
                }
                runner_options.update(root_runner_options(message, client))
                result = self._runner(
                    client,
                    assessment_id.strip(),
                    checkpointer=saver,
                    store=store,
                    **runner_options,
                )
                if result.get("errorType") == NativeRootRecoveryRequired.__name__:
                    raise NonRetryableAgentBoundaryError(NativeRootRecoveryRequired.__name__)
                return result
        except AssessmentApiError as error:
            if error.code in {_LEASE_HELD, _NOT_ACTIVE}:
                # Already running, or no longer ACTIVE: a duplicate/stale delivery, not an error.
                return {"state": "SKIPPED", "reason": error.code}
            if error.retryable:
                raise
            raise NonRetryableAgentBoundaryError(f"assessment root rejected: {error.code}") from error
