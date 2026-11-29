import urllib.error

import pytest

import entrypoint

LOCAL_SERVER = ("python", "-m", "tools.common.capabilities.agent_runtime.local_server")


class _Response:
    def __init__(self, status):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False


def test_local_server_waits_until_the_api_answers(monkeypatch):
    monkeypatch.setenv("NESTJS_API_BASE_URL", "http://api.test:4000/")
    answers = [urllib.error.URLError("refused"), _Response(503), _Response(200)]
    urls = []

    def fake_urlopen(url, timeout):
        urls.append(url)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(entrypoint.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(entrypoint.time, "sleep", lambda _seconds: None)

    entrypoint._wait_for_api_before_server(LOCAL_SERVER)

    assert urls == ["http://api.test:4000/health"] * 3


def test_wait_fails_clearly_after_the_readiness_timeout(monkeypatch):
    monkeypatch.setenv("NESTJS_API_BASE_URL", "http://api.test:4000")
    monkeypatch.setenv("LCSP_AGENT_RUNTIME_API_READY_TIMEOUT_SECONDS", "0")
    monkeypatch.setattr(
        entrypoint.urllib.request,
        "urlopen",
        lambda *_a, **_k: (_ for _ in ()).throw(urllib.error.URLError("refused")),
    )
    with pytest.raises(RuntimeError, match="Nest API was not ready"):
        entrypoint._wait_for_api_before_server(LOCAL_SERVER)


def test_other_server_commands_do_not_wait(monkeypatch):
    monkeypatch.setenv("NESTJS_API_BASE_URL", "http://api.test:4000")
    monkeypatch.setattr(
        entrypoint.urllib.request, "urlopen",
        lambda *_a, **_k: pytest.fail("langgraph dev must not wait for the API"),
    )
    entrypoint._wait_for_api_before_server(("langgraph", "dev"))
