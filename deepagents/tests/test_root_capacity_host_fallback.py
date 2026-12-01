import sys

import pytest

from tools.common.capabilities.agent_runtime import root_capacity


@pytest.mark.skipif(sys.platform != "linux", reason="reads Linux procfs/cgroup state")
def test_host_fallback_supplies_missing_pressure_metrics_only_when_enabled(monkeypatch):
    # Simulate a host with neither cgroup-v2 nor host PSI, even on a Linux CI runner.
    monkeypatch.setattr(root_capacity, "_pressure", lambda _: None)
    monkeypatch.setattr(root_capacity, "_cgroup_limits", lambda *_: dict(
        cgroupObserved=False, cgroupMemoryLimitBytes=None, cgroupMemoryAvailableBytes=None,
        cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None))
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
    # Real host PSI is valid in production. Only the synthetic fallback is prohibited.
    monkeypatch.setattr(root_capacity, "_pressure", lambda _: None)
    monkeypatch.setattr(root_capacity, "_cgroup_limits", lambda *_: dict(
        cgroupObserved=False, cgroupMemoryLimitBytes=None, cgroupMemoryAvailableBytes=None,
        cgroupCpuLimitCores=None, cpuPressure=None, diskPressure=None))
    monkeypatch.delenv("LCSP_ROOT_CAPACITY_RABBITMQ_MANAGEMENT_URL", raising=False)
    monkeypatch.setenv("LCSP_HOST_CAPACITY_FALLBACK", "1")
    monkeypatch.setenv("NODE_ENV", "production")
    measured = root_capacity.resource_measurements()
    assert measured["cgroupObserved"] is False
    assert measured["cpuPressure"] is None and measured["diskPressure"] is None
