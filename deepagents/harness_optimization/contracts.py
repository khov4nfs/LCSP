"""Immutable research-only contracts; no arbitrary instruction or customer text fields."""
from __future__ import annotations

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

from evals.run_manifest import stable_hash

Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Count = Annotated[int, Field(strict=True, ge=0)]


class Failure(StrEnum):
    """Closed vocabulary: raw traces and model-authored strings never enter the library."""

    MISSING_EXCEPTION = "missing_exception"
    MISSING_OBLIGATION = "missing_obligation"
    WRONG_ACTOR = "wrong_actor"
    UNSUPPORTED_CLAIM = "unsupported_claim"
    WRONG_SCOPE = "wrong_scope"
    MISSING_EVIDENCE = "missing_evidence"
    UNNECESSARY_HITL = "unnecessary_hitl"


class Guidance(StrEnum):
    """Only checked-in candidate guidance may be selected by the offline editors."""

    VERIFY_REFERENCES = "verify_references"
    DECOMPOSE_OBLIGATIONS = "decompose_obligations"
    RESOLVE_ACTOR_TRIGGER = "resolve_actor_trigger"
    VERIFY_ENTAILMENT = "verify_entailment"
    VERIFY_SCOPE = "verify_scope"
    TRACE_EVIDENCE = "trace_evidence"
    CHECK_KNOWN_FACTS = "check_known_facts"


class ResearchModel(BaseModel):
    """Immutable, strictly bounded research records."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class ExecutionPins(ResearchModel):
    """The same configuration is required for every arm and repeat."""

    model: Digest
    instruction_bundle: Digest
    tool_inventory: Digest
    skills: Digest
    corpus: Digest
    input_snapshot: Digest
    policy: Digest
    evaluation_config: Digest


class HarnessVersion(ResearchModel):
    """Content-addressed overlay on an unchanged instruction bundle."""

    pins: ExecutionPins
    guidance: tuple[Guidance, ...] = ()
    parent: Digest | None = None

    def version_id(self) -> str:
        """Business purpose: Identify the exact research harness for replay.

        Business rules:
        - Bind pins, parent and ordered guidance, including catalog text.

        Execution flow:
        1. Resolve catalog entries.
        2. Hash the complete manifest.

        Failure cases:
        - Invalid guidance cannot be resolved.

        Side effects:
        - Pure computation; no runtime registration.
        """
        from harness_optimization.editors import CATALOG

        return stable_hash({
            **self.model_dump(mode="json"),
            "resolved_guidance": [CATALOG[item] for item in self.guidance],
        })


class FixtureCase(ResearchModel):
    """Public synthetic scenario, not a legal gold or repository input."""

    case_id: Literal["synthetic-exception", "synthetic-obligation", "synthetic-actor",
                     "synthetic-entailment", "synthetic-scope", "synthetic-evidence",
                     "synthetic-hitl", "synthetic-control"]
    failures: tuple[Failure, ...] = ()


class Observation(ResearchModel):
    """Bounded diagnostic receipt; no free text, output bodies or provider claims."""

    case_id: Digest
    repeat: Count
    version: Digest
    pins: Digest
    failures: tuple[Failure, ...]
    security_violations: Count = 0
    input_tokens: Count | None = None
    output_tokens: Count | None = None
    provider_cost_usd: float | None = None
    latency_ms: Count | None = None
    evidence_mode: Literal["SYNTHETIC_FIXTURE"] = "SYNTHETIC_FIXTURE"


class Experiment(ResearchModel):
    """Hard limits on the offline experiment; no credential or LIVE option."""

    baseline: HarnessVersion
    cases: tuple[FixtureCase, ...] = Field(min_length=1, max_length=32)
    repeats: int = Field(strict=True, ge=1, le=10, default=1)
    max_executions: int = Field(strict=True, ge=1, le=1280, default=128)


class ImprovementLesson(ResearchModel):
    """Candidate-only experience, scoped to the exact synthetic experiment."""

    failure: Failure
    guidance: Guidance
    experiment: Digest
    version: Digest
    status: Literal["CANDIDATE"] = "CANDIDATE"
    scope: Literal["SYNTHETIC_FIXTURE_ONLY"] = "SYNTHETIC_FIXTURE_ONLY"


class ExperimentReport(ResearchModel):
    """Reproducible research artifact; deliberately cannot represent production approval."""

    baseline: HarnessVersion
    invariant: HarnessVersion
    domain: HarnessVersion
    composed: HarnessVersion
    selected: HarnessVersion
    observations: tuple[Observation, ...]
    lessons: tuple[ImprovementLesson, ...]
    executions: Count
    release_status: Literal["BLOCKED"] = "BLOCKED"
    release_blockers: tuple[str, ...] = (
        "SYNTHETIC_EVIDENCE_ONLY", "INDEPENDENT_LEGAL_REVIEW_REQUIRED",
        "AUTHORIZED_PAIRED_EVALUATION_REQUIRED", "HOLDOUT_AND_NEGATIVE_CONTROLS_REQUIRED",
        "PRODUCTION_PINNING_AND_RELEASE_APPROVAL_REQUIRED",
    )
