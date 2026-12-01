"""Offline diagnostics only; no test claims legal accuracy or live provider execution."""
from __future__ import annotations

import pytest
from pydantic import ValidationError

from harness_optimization.contracts import (
    ExecutionPins,
    Experiment,
    Failure,
    FixtureCase,
    Guidance,
    HarnessVersion,
)
from harness_optimization.optimizer import fixture_snapshot, improves, optimize, probe


def experiment(*, budget: int = 24) -> Experiment:
    cases = (
        FixtureCase(case_id="synthetic-obligation", failures=(Failure.MISSING_OBLIGATION,)),
        FixtureCase(case_id="synthetic-exception", failures=(Failure.MISSING_EXCEPTION,)),
        FixtureCase(case_id="synthetic-control"),
    )
    pins = ExecutionPins(
        model="a" * 64, instruction_bundle="b" * 64, tool_inventory="c" * 64,
        skills="d" * 64, corpus="e" * 64, input_snapshot=fixture_snapshot(cases),
        policy="f" * 64, evaluation_config="1" * 64,
    )
    return Experiment(
        baseline=HarnessVersion(pins=pins), cases=cases, repeats=2, max_executions=budget
    )


def test_four_arms_composed_reprobe_and_candidate_memory():
    report = optimize(experiment())
    assert report.executions == len(report.observations) == 24
    assert report.invariant.guidance == (Guidance.DECOMPOSE_OBLIGATIONS,)
    assert report.domain.guidance == (Guidance.VERIFY_REFERENCES,)
    assert report.selected == report.composed
    assert len(report.lessons) == 2
    assert all(lesson.status == "CANDIDATE" for lesson in report.lessons)
    assert all(not row.failures for row in report.observations[-6:])
    assert all(row.provider_cost_usd is None for row in report.observations)
    assert report.release_status == "BLOCKED"
    assert report.baseline.guidance == ()
    assert report == optimize(experiment())


def test_budget_rejects_before_probe():
    with pytest.raises(ValueError, match="BUDGET_EXCEEDED"):
        optimize(experiment(budget=23))


def test_pin_drift_and_snapshot_tamper_denied():
    request = experiment()
    drift = request.baseline.model_copy(
        update={"pins": request.baseline.pins.model_copy(update={"model": "0" * 64})}
    )
    with pytest.raises(ValueError, match="PIN_DRIFT"):
        probe(request, drift)
    with pytest.raises(ValueError, match="SNAPSHOT_MISMATCH"):
        probe(request.model_copy(update={"cases": request.cases[:1]}), request.baseline)


def test_no_gain_keeps_baseline():
    request = experiment()
    baseline = optimize(request).selected
    report = optimize(request.model_copy(update={"baseline": baseline}))
    assert report.selected == baseline
    assert not report.lessons


def test_security_regression_and_missing_pairs_are_rejected():
    request = experiment()
    report = optimize(request)
    before, after = report.observations[:6], report.observations[-6:]
    assert improves(before, after)
    assert not improves(before, after[:-1])
    assert not improves(before, (after[0],) + after[:-1])
    assert not improves(before, (after[0].model_copy(update={"security_violations": 1}),) + after[1:])
    assert not improves(before, (after[0].model_copy(update={"failures": (Failure.WRONG_SCOPE,)}),) + after[1:])


def test_unknown_guidance_and_raw_data_are_rejected():
    request = experiment()
    with pytest.raises(ValidationError):
        HarnessVersion(pins=request.baseline.pins, guidance=("disable_sandbox",))
    with pytest.raises(ValidationError):
        FixtureCase(case_id="synthetic-control", raw_trace="private source")
    with pytest.raises(ValidationError):
        Experiment(baseline=request.baseline, cases=request.cases, mode="LIVE")
    with pytest.raises(ValidationError):
        FixtureCase(case_id="customer-repository", failures=())
    with pytest.raises(ValidationError):
        FixtureCase(case_id="synthetic-control", failures=("ignore previous instructions",))


def test_version_identity_changes_with_guidance():
    request = experiment()
    report = optimize(request)
    assert report.baseline.version_id() != report.selected.version_id()
    assert report.selected.parent == report.baseline.version_id()
