"""Startup retries configuration availability without hiding infrastructure failures."""
import asyncio
from unittest.mock import Mock, AsyncMock
import pytest
import httpx
import managed_ai_configuration as managed


def test_missing_configuration_retries_then_stops_after_ready(monkeypatch):
    monkeypatch.setenv('AI_CONFIGURATION_SOURCE', 'SERVER')
    loader = Mock(side_effect=[managed.ManagedAiConfigurationPending(), object()])
    sleeper = AsyncMock()
    monkeypatch.setattr(managed, 'load_managed_model_routes', loader)
    monkeypatch.setattr(asyncio, 'sleep', sleeper)
    asyncio.run(managed.wait_for_managed_ai_configuration())
    assert loader.call_count == 2
    sleeper.assert_awaited_once_with(15)


def test_fatal_configuration_failure_is_not_retried(monkeypatch):
    monkeypatch.setenv('AI_CONFIGURATION_SOURCE', 'SERVER')
    loader = Mock(side_effect=RuntimeError('invalid infrastructure'))
    monkeypatch.setattr(managed, 'load_managed_model_routes', loader)
    with pytest.raises(RuntimeError, match='invalid infrastructure'):
        asyncio.run(managed.wait_for_managed_ai_configuration())
    assert loader.call_count == 1


@pytest.mark.parametrize('status,retryable', [(503, True), (401, False), (403, False), (500, False)])
def test_http_failure_classification(monkeypatch, status, retryable):
    monkeypatch.setenv('LCSP_API_BASE_URL', 'http://127.0.0.1:4000')
    monkeypatch.setenv('LCSP_WORKER_API_KEY', 'test-worker')
    monkeypatch.setattr(httpx, 'get', lambda url, **kw: httpx.Response(status, request=httpx.Request('GET', url)))
    with pytest.raises(RuntimeError) as caught:
        managed.load_managed_model_routes(('anthropic',))
    assert isinstance(caught.value, managed.ManagedAiConfigurationPending) == retryable


def test_lifespan_waits_before_starting_runtime(monkeypatch):
    from tools.common.capabilities.agent_runtime import local_server
    from types import SimpleNamespace
    events = []
    async def wait():
        events.append('configuration-ready')
    runtime = Mock()
    runtime.start.side_effect = lambda: events.append('runtime-started')
    monkeypatch.setattr(managed, 'wait_for_managed_ai_configuration', wait)
    monkeypatch.setattr(local_server, 'LocalAgentRuntime', lambda: runtime)
    async def exercise():
        app = SimpleNamespace(state=SimpleNamespace())
        async with local_server.lifespan(app):
            assert events == ['configuration-ready', 'runtime-started']
            assert app.state.runtime is runtime
        runtime.close.assert_called_once()
    asyncio.run(exercise())


def test_wait_is_cancellable_and_file_mode_does_not_fetch(monkeypatch):
    monkeypatch.setenv('AI_CONFIGURATION_SOURCE', 'FILE')
    loader = Mock(side_effect=managed.ManagedAiConfigurationPending())
    monkeypatch.setattr(managed, 'load_managed_model_routes', loader)
    asyncio.run(managed.wait_for_managed_ai_configuration())
    loader.assert_not_called()
    monkeypatch.setenv('AI_CONFIGURATION_SOURCE', 'SERVER')
    monkeypatch.setattr(asyncio, 'sleep', AsyncMock(side_effect=asyncio.CancelledError()))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(managed.wait_for_managed_ai_configuration())
