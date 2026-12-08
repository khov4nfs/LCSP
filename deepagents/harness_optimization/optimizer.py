"""Provider-free Propose–Probe–Compose loop with paired comparisons and fail-closed release."""
from __future__ import annotations

from evals.run_manifest import stable_hash
from harness_optimization.contracts import (
    Experiment,
    ExperimentReport,
    FixtureCase,
    HarnessVersion,
    ImprovementLesson,
    Observation,
)
from harness_optimization.editors import DOMAIN, INVARIANT, propose


def fixture_snapshot(cases: tuple[FixtureCase, ...]) -> str:
    """Business purpose: Fingerprint the exact public synthetic inputs.

    Business rules:
    - Case order and failure categories are significant.

    Execution flow:
    1. Serialize the typed cases.
    2. Compute the canonical digest.

    Failure cases:
    - Invalid case records fail validation before hashing.

    Side effects:
    - Pure computation.
    """
    return stable_hash([case.model_dump(mode="json") for case in cases])


def probe(experiment: Experiment, version: HarnessVersion) -> tuple[Observation, ...]:
    """Business purpose: Exercise one offline arm over the same cases and repeats.

    Business rules:
    - No provider, tool execution, hidden gold, or customer data is supported.

    Execution flow:
    1. Verify pins.
    2. Simulate removal of mapped failure categories.

    Failure cases:
    - Drifted pins or fixture snapshot raise before any arm is evaluated.

    Side effects:
    - Returns synthetic receipts; no fabricated cost or token measurements.
    """
    if version.pins != experiment.baseline.pins:
        raise ValueError("HARNESS_EXECUTION_PIN_DRIFT")
    if version.pins.input_snapshot != fixture_snapshot(experiment.cases):
        raise ValueError("HARNESS_FIXTURE_SNAPSHOT_MISMATCH")
    mapping = {**INVARIANT, **DOMAIN}
    pin_digest = stable_hash(version.pins.model_dump(mode="json"))
    return tuple(
        Observation(
            case_id=stable_hash(case.model_dump(mode="json")),
            repeat=repeat,
            version=version.version_id(),
            pins=pin_digest,
            failures=tuple(sorted({failure for failure in case.failures
                                   if mapping.get(failure) not in version.guidance})),
        )
        for case in experiment.cases
        for repeat in range(experiment.repeats)
    )


def improves(baseline: tuple[Observation, ...], candidate: tuple[Observation, ...]) -> bool:
    """Business purpose: Select an arm only if paired failures decrease without regression.

    Business rules:
    - Require exact case/repeat coverage, matching pins, and zero security failures.

    Execution flow:
    1. Align receipts.
    2. Reject regressions.
    3. Require strict improvement.

    Failure cases:
    - Missing, duplicate, mismatched or regressed receipts are not improvements.

    Side effects:
    - Pure comparison; no legal acceptance or promotion.
    """
    if not baseline or len(baseline) != len(candidate):
        return False
    previous = {(row.case_id, row.repeat): row for row in baseline}
    current = {(row.case_id, row.repeat): row for row in candidate}
    if len(previous) != len(baseline) or len(current) != len(candidate) or previous.keys() != current.keys():
        return False
    if len({row.version for row in baseline}) != 1 or len({row.version for row in candidate}) != 1:
        return False
    strict_gain = False
    for key, old in previous.items():
        new = current[key]
        if (old.pins != new.pins or old.security_violations or new.security_violations
                or not set(new.failures) <= set(old.failures)):
            return False
        strict_gain |= set(new.failures) < set(old.failures)
    return strict_gain


def optimize(experiment: Experiment) -> ExperimentReport:
    """Business purpose: Run one bounded adaptive harness research iteration.

    Business rules:
    - All four arms share pins; composition is re-probed; baseline is rollback.

    Execution flow:
    1. Admit budget.
    2. Probe baseline and both editors.
    3. Compose supported guidance and re-probe.
    4. Keep only a non-regressing improvement and candidate lessons.

    Failure cases:
    - Reject duplicate cases, malformed guidance ordering or inadequate budget.

    Side effects:
    - Returns immutable offline receipts; never promotes or dispatches a model.
    """
    required = 4 * len(experiment.cases) * experiment.repeats
    if required > experiment.max_executions:
        raise ValueError("HARNESS_EXECUTION_BUDGET_EXCEEDED")
    if len({case.case_id for case in experiment.cases}) != len(experiment.cases):
        raise ValueError("HARNESS_DUPLICATE_CASE")
    baseline = experiment.baseline
    if baseline.guidance != tuple(sorted(set(baseline.guidance))):
        raise ValueError("HARNESS_NONCANONICAL_GUIDANCE")
    before = probe(experiment, baseline)
    invariant = propose(baseline, before, domain=False)
    domain = propose(baseline, before, domain=True)
    inv_results = probe(experiment, invariant)
    dom_results = probe(experiment, domain)

    # Only independently improving arms contribute; the combined version must pass again.
    selected_guidance = set(baseline.guidance)
    if improves(before, inv_results):
        selected_guidance.update(invariant.guidance)
    if improves(before, dom_results):
        selected_guidance.update(domain.guidance)
    composed = HarnessVersion(
        pins=baseline.pins, guidance=tuple(sorted(selected_guidance)), parent=baseline.version_id()
    )
    after = probe(experiment, composed)
    selected = composed if improves(before, after) else baseline
    observations = before + inv_results + dom_results + after
    experiment_id = stable_hash(experiment.model_dump(mode="json"))
    mapping = {**INVARIANT, **DOMAIN}
    resolved = {failure for row in before for failure in row.failures} - {
        failure for row in after for failure in row.failures
    }
    lessons = tuple(
        ImprovementLesson(
            failure=failure, guidance=mapping[failure],
            experiment=experiment_id, version=selected.version_id(),
        )
        for failure in sorted(resolved)
        if selected != baseline and mapping.get(failure) in selected.guidance
    )
    return ExperimentReport(
        baseline=baseline, invariant=invariant, domain=domain, composed=composed,
        selected=selected, observations=observations, lessons=lessons, executions=required,
    )
