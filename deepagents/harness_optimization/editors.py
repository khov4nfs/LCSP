"""Two bounded research editors. Candidate text is reviewed source code, not a tool command."""
from __future__ import annotations

from types import MappingProxyType

from harness_optimization.contracts import Failure, Guidance, HarnessVersion, Observation

# Target identities are existing LCSP instruction inventory entries. These overlays are
# research artifacts only; they are never written to the production instruction loader.
CATALOG = MappingProxyType({
    Guidance.VERIFY_REFERENCES: ("preparation.common", "Resolve referenced provisions and applicable exceptions before drafting an obligation."),
    Guidance.DECOMPOSE_OBLIGATIONS: ("preparation.authoring", "Separate independent duties while retaining source-grounded conditions."),
    Guidance.RESOLVE_ACTOR_TRIGGER: ("preparation.authoring", "Identify the obligated actor and triggering facts before deciding applicability."),
    Guidance.VERIFY_ENTAILMENT: ("preparation.authoring", "Require source entailment; distinguish a verification artifact from an obligation."),
    Guidance.VERIFY_SCOPE: ("preparation.development-overlay", "Apply canonical development scope and preserve unresolved legal review."),
    Guidance.TRACE_EVIDENCE: ("assessment-root.system", "Trace evidence through relevant data flow and configuration before concluding a violation."),
    Guidance.CHECK_KNOWN_FACTS: ("assessment-root.system", "Reuse accepted facts and ask only for material unresolved information."),
})

INVARIANT = MappingProxyType({
    Failure.MISSING_EVIDENCE: Guidance.TRACE_EVIDENCE,
    Failure.UNNECESSARY_HITL: Guidance.CHECK_KNOWN_FACTS,
    Failure.MISSING_OBLIGATION: Guidance.DECOMPOSE_OBLIGATIONS,
})
DOMAIN = MappingProxyType({
    Failure.MISSING_EXCEPTION: Guidance.VERIFY_REFERENCES,
    Failure.WRONG_ACTOR: Guidance.RESOLVE_ACTOR_TRIGGER,
    Failure.UNSUPPORTED_CLAIM: Guidance.VERIFY_ENTAILMENT,
    Failure.WRONG_SCOPE: Guidance.VERIFY_SCOPE,
})


def propose(
    baseline: HarnessVersion, observations: tuple[Observation, ...], *, domain: bool
) -> HarnessVersion:
    """Business purpose: Propose bounded guidance from observed failure categories.

    Business rules:
    - Editors select only catalog entries; no executable or free-text edits.

    Execution flow:
    1. Select the editor vocabulary.
    2. Deduplicate and order proposals.

    Failure cases:
    - Invalid failure categories are rejected by the observation contract before proposing guidance.

    Side effects:
    - Returns a research version without modifying any instruction files.
    """
    mapping = DOMAIN if domain else INVARIANT
    additions = {
        mapping[failure]
        for observation in observations
        for failure in observation.failures
        if failure in mapping
    }
    guidance = tuple(sorted(set(baseline.guidance) | additions))
    return HarnessVersion(pins=baseline.pins, guidance=guidance, parent=baseline.version_id())
