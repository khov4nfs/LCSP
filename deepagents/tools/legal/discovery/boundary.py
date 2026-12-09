"""Worker boundary for scheduled legal discovery: one job (source + kind) per command."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any, Callable

from structlog import get_logger

from tools.common.capabilities.agent_runtime.boundary import AgentBoundaryBase, NonRetryableAgentBoundaryError
from tools.common.capabilities.platform.api_client import WorkerApiClient, WorkerCallbackError
from tools.legal.discovery.adapters.base import LegalSourceAdapter
from tools.legal.discovery.adapters.congbao import CongBaoAdapter
from tools.legal.discovery.factory import SOURCE_SETTINGS, SOURCE_VBPL, build_adapter
from tools.legal.discovery.http_client import SourceError, SourceRejectedError, SourceUnavailableError
from tools.legal.discovery.models import RawCandidate
from tools.legal.discovery.relevance import RelevanceFilter

logger = get_logger(__name__)

LEGAL_DISCOVERY_RUN_COMMAND = "cron.legal-discovery.run.v1"
LEGAL_DISCOVERY_BOUNDARY_SOURCE = "lcsp.legal-discovery.v1"
JOB_DISCOVER = "DISCOVER"
JOB_CHECK_LIBRARY = "CHECK_LIBRARY"
JOB_BACKFILL = "BACKFILL"
RUN_STATE_RUNNING = "RUNNING"
RELEVANCE_CONFIG_PATH = Path(__file__).resolve().parents[3] / "config" / "legal_discovery_relevance.json"

FAILURE_API_REJECTED = "API_REJECTED"
FAILURE_API_UNAVAILABLE = "API_UNAVAILABLE"
# Limits the API contract enforces on a posted candidate; anything beyond them would reject the whole page.
MAX_TITLE = 2000
MAX_NUMBER = 200
MAX_EXTERNAL_ID = 200
MAX_TYPE = 200
MAX_ISSUER = 300
MAX_URL = 2048

STATUS_COMPLETED = "COMPLETED"
STATUS_FAILED = "FAILED"
STATUS_STOPPED = "STOPPED"
STATUS_STALE = "STALE"


class LegalDiscoveryBoundary(AgentBoundaryBase):
    """Runs one discovery job: finds candidates or re-checks library documents; never writes the library."""

    boundary_source = LEGAL_DISCOVERY_BOUNDARY_SOURCE
    source_event = LEGAL_DISCOVERY_RUN_COMMAND
    requires_rbac = False
    retry_delays_seconds = (60, 300, 1800)

    def __init__(
        self,
        config: Any,
        rbac_client: Any | None = None,
        api_client: WorkerApiClient | None = None,
        adapter_factory: Callable[[str], LegalSourceAdapter] = build_adapter,
        relevance: RelevanceFilter | None = None,
    ) -> None:
        super().__init__(config, rbac_client)
        self._api = api_client or WorkerApiClient(config.nestjs_api_base_url, config.worker_api_key)
        self._adapter_factory = adapter_factory
        self._relevance = relevance or RelevanceFilter.from_file(RELEVANCE_CONFIG_PATH)

    def handle(self, message: dict[str, Any], correlationId: str) -> dict[str, Any]:
        """Business purpose: Run one scheduled discovery job so new official documents reach administrator review
        and library documents whose legal effect changed are flagged, without touching the legal library.

        Business rules:
        - A command names one source and one job kind (DISCOVER or CHECK_LIBRARY; BACKFILL only for VBPL);
          anything else is rejected.
        - Discovery only reads official sources and posts candidates, cursors, failures and observations to the
          API; it never imports, activates or edits a library document.
        - A transient source outage records a failure for the job and ends the run; the next scheduled tick
          retries, so an outage does not dead-letter the message. A policy or shape violation records the failure
          and fails loudly, because retrying cannot fix it.
        - The same split applies when the API refuses the worker's call: a 4xx (API_REJECTED) cannot be fixed by
          retrying, while an unreachable or failing API (API_UNAVAILABLE) is retried at the next tick.

        Execution flow:
        1. Validate the command and build the adapter for its source.
        2. DISCOVER: read the job cursor, ask the adapter for newer documents, score each with the relevance
           filter and post them with the next cursor in one call.
        3. CHECK_LIBRARY: list the library documents of this source, ask the adapter for each current state and
           post an observation per document, skipping documents that cannot be checked.
        4. On a source failure, post the failure code for the job.

        Failure cases:
        - NonRetryableAgentBoundaryError for an invalid command, a rejected source response or an API 4xx (failure
          recorded first); a transient SourceUnavailableError or an API outage returns a FAILED result with the
          failure code.

        Side effects:
        - Outbound reads from the official source and authenticated API writes (candidates, cursor, failures,
          observations); no library mutation, no LLM call.
        """
        source, job_kind = self._read_command(message)
        try:
            adapter = self._adapter_factory(source)
            if job_kind == JOB_DISCOVER:
                return self._discover(adapter, source, correlationId)
            if job_kind == JOB_BACKFILL:
                return self._backfill(adapter, source, correlationId, message)
            return self._check_library(adapter, source, correlationId)
        except SourceUnavailableError as exc:
            self._record_failure(source, job_kind, exc.code)
            logger.warning("LEGAL_DISCOVERY_SOURCE_UNAVAILABLE", source=source, jobKind=job_kind, code=exc.code, correlationId=correlationId)
            return {"status": STATUS_FAILED, "source": source, "jobKind": job_kind, "failureCode": exc.code}
        except SourceRejectedError as exc:
            self._record_failure(source, job_kind, exc.code)
            raise NonRetryableAgentBoundaryError(f"legal discovery rejected {source}/{job_kind}: {exc.code}") from exc
        except WorkerCallbackError as exc:
            if exc.status_code is not None and 400 <= exc.status_code < 500:
                self._record_failure(source, job_kind, FAILURE_API_REJECTED)
                raise NonRetryableAgentBoundaryError(f"legal discovery API rejected {source}/{job_kind}") from exc
            self._record_failure(source, job_kind, FAILURE_API_UNAVAILABLE)
            logger.warning("LEGAL_DISCOVERY_API_UNAVAILABLE", source=source, jobKind=job_kind, correlationId=correlationId)
            return {"status": STATUS_FAILED, "source": source, "jobKind": job_kind, "failureCode": FAILURE_API_UNAVAILABLE}

    def _read_command(self, message: dict[str, Any]) -> tuple[str, str]:
        """Business purpose: Accept only commands for the two supported sources and job kinds.

        Business rules:
        - Source must have discovery settings and the job kind must be DISCOVER or CHECK_LIBRARY.

        Execution flow:
        1. Read source and jobKind from the command.
        2. Reject unknown values.

        Failure cases:
        - Raises NonRetryableAgentBoundaryError for a missing or unsupported source or job kind.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        source = str(message.get("source") or "")
        job_kind = str(message.get("jobKind") or "")
        valid_job = job_kind in (JOB_DISCOVER, JOB_CHECK_LIBRARY) or (job_kind == JOB_BACKFILL and source == SOURCE_VBPL)
        if source not in SOURCE_SETTINGS or not valid_job:
            raise NonRetryableAgentBoundaryError(f"invalid legal discovery command: source={source!r} jobKind={job_kind!r}")
        return source, job_kind

    def _discover(self, adapter: LegalSourceAdapter, source: str, correlation_id: str) -> dict[str, Any]:
        """Business purpose: Turn newly published documents into scored candidates and advance the job cursor only
        together with their persistence.

        Business rules:
        - Every candidate is scored; those below the threshold are still posted (flagged) so tuning is possible.
        - Candidates and the next cursor travel in one request so the cursor cannot move past unsaved work.
        - The selected Gazette baseline runs until its own completion is recorded, even when RSS already has a cursor.

        Execution flow:
        1. Read the stored cursor for the job.
        2. Ask the adapter for newer documents and score them.
        3. Save the RSS page, then verify and submit the baseline if the API reports it is pending.

        Failure cases:
        - RSS errors leave its cursor unchanged. Baseline errors leave its marker pending and retain the saved RSS page.

        Side effects:
        - Updates RSS state and, when needed, submits a second page with the baseline and its completion marker.
        """
        state = self._api.get_discovery_job_state(source, JOB_DISCOVER)
        cursor = state.get("cursor") if isinstance(state, dict) else None
        page = adapter.discover(cursor)
        payload = {
            "source": source,
            "jobKind": JOB_DISCOVER,
            "candidates": self._postable_candidates(page.candidates, correlation_id),
            "nextCursor": page.next_cursor,
        }
        saved = self._api.post_discovery_page(payload)
        logger.info("LEGAL_DISCOVERY_PAGE_POSTED", source=source, count=len(payload["candidates"]), correlationId=correlation_id)
        # Only an API that exposes the marker can acknowledge the baseline durably during rolling upgrades.
        if isinstance(adapter, CongBaoAdapter) and isinstance(state, dict) and "bootstrapCompletedAt" in state and state["bootstrapCompletedAt"] is None:
            baseline = adapter.discover_baseline()
            candidates = self._postable_candidates(baseline, correlation_id)
            if not candidates or len(candidates) != len(baseline):
                raise SourceRejectedError("CONGBAO_BASELINE_CANDIDATE_INVALID")
            self._api.post_discovery_page({
                "source": source,
                "jobKind": JOB_DISCOVER,
                "candidates": [{**candidate, "passedFilter": True} for candidate in candidates],
                "nextCursor": None,
                "bootstrapCompleted": True,
            })
        return {"status": STATUS_COMPLETED, "source": source, "jobKind": JOB_DISCOVER, "candidates": len(payload["candidates"]), "saved": saved}

    def _postable_candidates(self, candidates: tuple[RawCandidate, ...], correlation_id: str) -> list[dict[str, Any]]:
        """Business purpose: Make sure one malformed item from an official source can never block the whole page,
        and with it the cursor, from being saved.

        Business rules:
        - An over-long title is trimmed and an over-long number, type or issuer is dropped, since they only help
          matching and display.
        - An item without an https link, with an over-long link or external id, or without a title cannot be
          stored or reviewed, so it is skipped and logged instead of rejecting the page.

        Execution flow:
        1. Normalize each candidate; log and skip those that cannot be stored.
        2. Score the rest and build their payloads.

        Failure cases:
        - None raised; unstorable candidates are skipped with a warning.

        Side effects:
        - Logs one warning per skipped candidate; otherwise pure.
        """
        payloads: list[dict[str, Any]] = []
        for candidate in candidates:
            title = (candidate.title or "").strip()[:MAX_TITLE]
            if (
                not title
                or not candidate.external_id
                or len(candidate.external_id) > MAX_EXTERNAL_ID
                or not candidate.source_url.startswith("https://")
                or len(candidate.source_url) > MAX_URL
            ):
                logger.warning("LEGAL_DISCOVERY_CANDIDATE_SKIPPED", source=candidate.source, externalId=candidate.external_id[:50], correlationId=correlation_id)
                continue
            number = candidate.document_number
            issuer = candidate.issuing_body
            kind = candidate.document_type
            payloads.append(
                self._candidate_payload(
                    replace(
                        candidate,
                        title=title,
                        document_number=number if number and len(number) <= MAX_NUMBER else None,
                        document_type=kind if kind and len(kind) <= MAX_TYPE else None,
                        issuing_body=issuer if issuer and len(issuer) <= MAX_ISSUER else None,
                    )
                )
            )
        return payloads

    def _candidate_payload(self, candidate: RawCandidate) -> dict[str, Any]:
        """Business purpose: Attach the relevance verdict to a candidate in the shape the API contract expects.

        Business rules:
        - The payload carries the filter's score, reasons and pass/fail so the API can store filtered-out items.

        Execution flow:
        1. Score the candidate.
        2. Map the fields to the camelCase contract.

        Failure cases:
        - None raised; a candidate that fails the filter is returned with passedFilter False.

        Side effects:
        - Pure: no I/O, persistence or network.
        """
        verdict = self._relevance.evaluate(candidate)
        return {
            "source": candidate.source,
            "externalId": candidate.external_id,
            "documentNumber": candidate.document_number,
            "title": candidate.title,
            "documentType": candidate.document_type,
            "issuingBody": candidate.issuing_body,
            "issuedDate": candidate.issued_date,
            "effectiveDate": candidate.effective_date,
            "sourceUrl": candidate.source_url,
            "effectStatus": candidate.effect_status,
            "relevanceScore": verdict.score,
            "matchedReasons": list(verdict.reasons),
            "passedFilter": verdict.passed,
        }

    def _backfill(self, adapter: LegalSourceAdapter, source: str, correlation_id: str, message: dict[str, Any]) -> dict[str, Any]:
        """Business purpose: Run one batch of the administrator-started scan of VBPL's document list and hand the
        API what it found together with the place to resume from.

        Business rules:
        - The batch runs only while the API says the backfill is RUNNING; after a stop (or when it finished or never
          started) a queued command does nothing and posts nothing, so Stop takes effect at the next batch.
        - Candidates, the next cursor, this batch's totals and the finished flag travel in one request, so the
          cursor cannot move past unsaved work; the API decides whether to queue another batch.
        - A command carries the run it belongs to and the cursor it continues from; one whose run or cursor no
          longer matches the job state (left over from an earlier run, a redelivery, or a batch another command
          already took) does nothing, so two chains can never run side by side.
        - Candidates the API would reject are skipped individually; the scan's batch size and give-up limits come
          from the relevance configuration.

        Execution flow:
        1. Read the job state; stop quietly unless it is RUNNING and the command is current.
        2. Ask the adapter for one batch from the stored cursor.
        3. Post the batch and return its counts.

        Failure cases:
        - Source errors propagate to `handle`, which records the failure (the API then stops the run) and returns
          FAILED or raises non-retryable; the cursor does not move.

        Side effects:
        - One API read, at most one API write, and the adapter's read-only requests to VBPL.
        """
        state = self._api.get_discovery_job_state(source, JOB_BACKFILL)
        state = state if isinstance(state, dict) else {}
        if state.get("runState") != RUN_STATE_RUNNING:
            logger.info("LEGAL_DISCOVERY_BACKFILL_NOT_RUNNING", runState=state.get("runState"), correlationId=correlation_id)
            return {"status": STATUS_STOPPED, "source": source, "jobKind": JOB_BACKFILL}
        stale = ("runStartedAt" in message and message["runStartedAt"] != state.get("runStartedAt")) or (
            "fromCursor" in message and message["fromCursor"] != state.get("cursor")
        )
        if stale:
            logger.info("LEGAL_DISCOVERY_BACKFILL_COMMAND_STALE", cursor=state.get("cursor"), correlationId=correlation_id)
            return {"status": STATUS_STALE, "source": source, "jobKind": JOB_BACKFILL}
        settings = self._relevance.backfill
        batch = adapter.backfill_batch(  # type: ignore[attr-defined]
            state.get("cursor"), max_gateway_reads=settings.max_gateway_reads, relevance=self._relevance
        )
        payload = {
            "source": source,
            "jobKind": JOB_BACKFILL,
            "candidates": self._postable_candidates(batch.candidates, correlation_id),
            "nextCursor": batch.next_cursor,
            "fromCursor": state.get("cursor"),
            "finished": batch.finished,
            "progress": {
                "scannedUrls": batch.scanned_urls,
                "gatewayReads": batch.gateway_reads,
                "skippedDocuments": batch.skipped_documents,
            },
        }
        saved = self._api.post_discovery_page(payload)
        logger.info(
            "LEGAL_DISCOVERY_BACKFILL_BATCH_POSTED",
            count=len(payload["candidates"]),
            cursor=batch.next_cursor,
            finished=batch.finished,
            correlationId=correlation_id,
        )
        return {"status": STATUS_COMPLETED, "source": source, "jobKind": JOB_BACKFILL, "candidates": len(payload["candidates"]), "saved": saved}

    def _check_library(self, adapter: LegalSourceAdapter, source: str, correlation_id: str) -> dict[str, Any]:
        """Business purpose: Find out whether documents already in the library changed legal effect at the source.

        Business rules:
        - Only documents of this source are checked; one document failing never blocks the others.
        - If every checked document fails the job is recorded as failed, so a dead source is visible.
        - A run that checked at least one document, or had nothing to check, is recorded as a success so a quiet
          healthy source is not mistaken for a stalled one.

        Execution flow:
        1. List the source's library documents from the API.
        2. For each, read its current official state and post an observation.
        3. Count checked and skipped documents; record a failure when nothing could be checked, otherwise a success.

        Failure cases:
        - Per-document source errors are skipped; a failed listing propagates to `handle`.

        Side effects:
        - One API read, one API write per checked document, one read request per document to the source.
        """
        documents = self._api.list_library_documents_for_check(source)
        checked = skipped = 0
        last_code = ""
        for document in documents:
            try:
                observation = adapter.check_update(document["sourceUrl"])
            except SourceError as exc:
                skipped += 1
                last_code = exc.code
                logger.warning("LEGAL_DISCOVERY_CHECK_SKIPPED", documentId=document.get("documentId"), code=exc.code, correlationId=correlation_id)
                continue
            self._api.post_document_observation(
                {
                    "documentId": document["documentId"],
                    "source": source,
                    "effectStatus": observation.effect_status,
                    "contentSha256": observation.content_sha256,
                }
            )
            checked += 1
        if documents and checked == 0:
            self._record_failure(source, JOB_CHECK_LIBRARY, last_code)
            return {"status": STATUS_FAILED, "source": source, "jobKind": JOB_CHECK_LIBRARY, "failureCode": last_code, "checked": 0, "skipped": skipped}
        self._record_success(source, JOB_CHECK_LIBRARY)
        return {"status": STATUS_COMPLETED, "source": source, "jobKind": JOB_CHECK_LIBRARY, "checked": checked, "skipped": skipped}

    def _record_success(self, source: str, job_kind: str) -> None:
        """Business purpose: Let administrators see that a job ran to the end even though it produced no page.

        Business rules:
        - A success moves only the last-success time; the job cursor is untouched.

        Execution flow:
        1. Post the source and job kind to the API.

        Failure cases:
        - An API error is logged and swallowed because the run's real work already finished.

        Side effects:
        - One authenticated API write.
        """
        try:
            self._api.post_discovery_success({"source": source, "jobKind": job_kind})
        except Exception:  # noqa: BLE001 - the checks already happened; a missing timestamp must not fail the run
            logger.exception("LEGAL_DISCOVERY_SUCCESS_NOT_RECORDED", source=source, jobKind=job_kind)

    def _record_failure(self, source: str, job_kind: str, failure_code: str) -> None:
        """Business purpose: Let administrators see which source last failed and why, without moving its cursor.

        Business rules:
        - A failure never advances the cursor or the last-success time.

        Execution flow:
        1. Post the source, job kind and failure code to the API.

        Failure cases:
        - An API error is logged and swallowed so it cannot hide the original source failure.

        Side effects:
        - One authenticated API write.
        """
        try:
            self._api.post_discovery_failure({"source": source, "jobKind": job_kind, "failureCode": failure_code})
        except Exception:  # noqa: BLE001 - recording the failure must not mask the source error
            logger.exception("LEGAL_DISCOVERY_FAILURE_NOT_RECORDED", source=source, jobKind=job_kind, code=failure_code)
