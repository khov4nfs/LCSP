import sys

import pytest

from tools.common.capabilities.agent_runtime import root_capacity


def test_linux_without_cgroup_does_not_treat_host_psi_as_authoritative(monkeypatch):
    # Why: Linux procfs can report host PSI even when the worker's cgroup is unobservable.
    # How: Simulate that combination and require the strict admission path to leave pressure unknown.
    # Invariant: A host-level metric cannot silently replace the missing cgroup metric in production.
    monkeypatch.setattr(root_capacity.sys, "platform", "linux")
    monkeypatch.setattr(root_capacity, "_pressure", lambda *_: 0.1)
    monkeypatch.setattr(root_capacity, "_cgroup_limits", lambda *_: dict(
        cgroupObserved=False, cgroupMemoryLimitBytes=None, cgroupMemoryAvailableBytes=None,
        cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None))
    monkeypatch.delenv("LCSP_HOST_CAPACITY_FALLBACK", raising=False)
    monkeypatch.setenv("NODE_ENV", "production")

    measured = root_capacity.resource_measurements()
    assert measured["cgroupObserved"] is False
    assert measured["cpuPressure"] is None
    assert measured["diskPressure"] is None


@pytest.mark.skipif(sys.platform != "linux", reason="reads Linux procfs/cgroup state")
def test_host_fallback_supplies_missing_pressure_metrics_only_when_enabled(monkeypatch):
    # Why: Verify host capacity fallback populates missing pressure metrics on Linux development hosts without cgroup v2.
    # How: Mock _cgroup_limits to simulate unobserved cgroup, and clear host PSI paths so fallback default logic is tested deterministically.
    # Invariant: Strict Linux nulls out missing pressure without cgroup, while development fallback supplies baseline defaults.
    monkeypatch.setattr(root_capacity, "_cgroup_limits", lambda *_: dict(
        cgroupObserved=False, cgroupMemoryLimitBytes=None, cgroupMemoryAvailableBytes=None,
        cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None))
    monkeypatch.setattr(root_capacity, "_pressure", lambda *_: None)
    monkeypatch.delenv("LCSP_ROOT_CAPACITY_RABBITMQ_MANAGEMENT_URL", raising=False)

    monkeypatch.delenv("LCSP_HOST_CAPACITY_FALLBACK", raising=False)
    strict = root_capacity.resource_measurements()
    assert strict["cgroupObserved"] is False
    assert strict["cpuPressure"] is None and strict["diskPressure"] is None

    monkeypatch.setenv("LCSP_HOST_CAPACITY_FALLBACK", "1")
    fallback = root_capacity.resource_measurements()
    assert fallback["cgroupObserved"] is True
    assert 0.0 <= fallback["cpuPressure"] <= 1.0
    assert fallback["diskPressure"] == 0.0


@pytest.mark.skipif(sys.platform != "linux", reason="reads Linux procfs/cgroup state")
def test_host_fallback_flag_is_ignored_in_production(monkeypatch):
    monkeypatch.setattr(root_capacity, "_cgroup_limits", lambda *_: dict(
        cgroupObserved=False, cgroupMemoryLimitBytes=None, cgroupMemoryAvailableBytes=None,
        cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None))
    monkeypatch.delenv("LCSP_ROOT_CAPACITY_RABBITMQ_MANAGEMENT_URL", raising=False)
    monkeypatch.setenv("LCSP_HOST_CAPACITY_FALLBACK", "1")
    monkeypatch.setenv("NODE_ENV", "production")
    measured = root_capacity.resource_measurements()
    assert measured["cgroupObserved"] is False
    assert measured["cpuPressure"] is None and measured["diskPressure"] is None
