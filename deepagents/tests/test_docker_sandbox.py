from __future__ import annotations

import json
import subprocess
from pathlib import Path

from tools.common.capabilities.platform import docker_sandbox
from tools.common.capabilities.platform.docker_sandbox import (
    DockerSandboxBackend,
    DockerSandboxManager,
    DockerSandboxSpec,
    REPOSITORY_ROOT,
    RUNTIME_ROOT,
    _sandbox_path,
    sandbox_spec_from_config,
)


def test_sandbox_spec_uses_thread_id_for_collision_safe_container_name() -> None:
    spec = sandbox_spec_from_config(
        {"configurable": {"thread_id": "assessment-thread-1"}}
    )

    assert spec.container_name.startswith("lcsp-repository-sandbox-")
    assert spec.container_name == DockerSandboxSpec("assessment-thread-1").container_name
    assert spec.container_name != DockerSandboxSpec("assessment-thread-2").container_name


def test_docker_run_does_not_expose_privileged_host_surfaces() -> None:
    calls = []

    def runner(args, input_bytes, timeout):
        calls.append(list(args))
        if args[1] == "inspect":
            return subprocess.CompletedProcess(args, 1, b"", b"missing")
        return subprocess.CompletedProcess(args, 0, b"container-id", b"")

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-1"), runner=runner)
    backend.ensure_running()

    run_args = calls[1]
    rendered = " ".join(run_args)
    assert "--privileged" not in run_args
    assert "/var/run/docker.sock" not in rendered
    assert "--network none" in rendered
    assert "--security-opt no-new-privileges" in rendered
    assert "--cap-drop ALL" in rendered
    assert "--user 1000:1000" in rendered
    assert "HOME=/workspace/runtime/home" in rendered
    assert "XDG_CACHE_HOME=/workspace/runtime/cache" in rendered
    assert "/workspace/runtime/graphify" in rendered
    assert "CBM_CACHE_DIR" not in rendered
    assert "--pids-limit 512" in rendered
    # The Codebase Memory index of a 3.4k-file repository is 352 MB and is published via a staging copy.
    assert "/workspace/runtime:rw,nosuid,nodev,mode=1777,size=2048m" in rendered
    assert "--entrypoint bash" in rendered
    assert "/workspace/repository" in rendered
    assert "/workspace/runtime" in rendered


def test_exec_timeout_zero_removes_the_limit_and_none_keeps_the_default() -> None:
    limits = []

    def runner(args, input_bytes, timeout):
        if args[1] == "exec":
            limits.append(timeout)
        if args[1] == "inspect":
            return subprocess.CompletedProcess(args, 1, b"", b"missing")
        return subprocess.CompletedProcess(args, 0, b"", b"")

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-1"), runner=runner)
    backend.execute("true", timeout=0)
    backend.execute("true")
    backend.execute("true", timeout=10)

    assert limits[-3:] == [None, docker_sandbox.DEFAULT_EXEC_TIMEOUT, 10]


def test_sandbox_path_virtualizes_repository_root() -> None:
    assert _sandbox_path("/") == REPOSITORY_ROOT
    assert _sandbox_path("src/app.py") == f"{REPOSITORY_ROOT}/src/app.py"
    assert _sandbox_path("/src/app.py") == f"{REPOSITORY_ROOT}/src/app.py"
    assert _sandbox_path("/workspace/repository/src/app.py") == (
        f"{REPOSITORY_ROOT}/src/app.py"
    )
    assert _sandbox_path("/workspace/runtime/state.json") == (
        f"{RUNTIME_ROOT}/state.json"
    )
    assert _sandbox_path("/tmp/probe") == "/tmp/probe"


def test_docker_runner_filters_forbidden_secret_environment(monkeypatch) -> None:
    captured = {}

    def fake_run(args, **kwargs):
        captured["env"] = kwargs["env"]
        return subprocess.CompletedProcess(args, 0, b"[]", b"")

    from tools.common.capabilities.platform import docker_sandbox

    monkeypatch.setattr(docker_sandbox.subprocess, "run", fake_run)
    monkeypatch.setenv("OPENAI_API_KEY", "secret")
    monkeypatch.setenv("DATABASE_URL", "postgres://secret")
    monkeypatch.setenv("LCSP_ALLOWED_FOR_TEST", "ok")

    docker_sandbox._run_docker(["docker", "inspect", "x"], None, 1)

    assert captured["env"]["LCSP_ALLOWED_FOR_TEST"] == "ok"
    assert "OPENAI_API_KEY" not in captured["env"]
    assert "DATABASE_URL" not in captured["env"]


def test_delete_allows_repository_workspace_paths() -> None:
    calls = []

    def runner(args, input_bytes, timeout):
        calls.append(list(args))
        if args[1] == "inspect":
            return subprocess.CompletedProcess(
                args,
                0,
                b'[{"State":{"Running":true}}]',
                b"",
            )
        return subprocess.CompletedProcess(args, 0, b"", b"")

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-1"), runner=runner)
    result = backend.delete("/workspace/repository/generated.txt")

    assert result.error is None
    assert any(
        "rm -rf -- /workspace/repository/generated.txt" in " ".join(call)
        for call in calls
    )


def test_upload_files_streams_content_over_stdin_not_command_arguments() -> None:
    calls = []
    content = b"repository archive bytes" * 10_000

    def runner(args, input_bytes, timeout):
        calls.append((list(args), input_bytes, timeout))
        if args[1] == "inspect":
            return subprocess.CompletedProcess(
                args,
                0,
                b'[{"State":{"Running":true}}]',
                b"",
            )
        return subprocess.CompletedProcess(args, 0, b"", b"")

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-1"), runner=runner)
    result = backend.upload_files(
        [("/tmp/lcsp-assessment-repository.tar.gz", content)]
    )

    assert result[0].error is None
    exec_calls = [call for call in calls if call[0][1] == "exec"]
    assert len(exec_calls) == 1
    exec_args, input_bytes, timeout = exec_calls[0]
    rendered = " ".join(exec_args)
    assert "-i" in exec_args
    assert input_bytes == content
    assert timeout is not None
    assert "/tmp/lcsp-assessment-repository.tar.gz" in exec_args
    assert "repository archive bytes" not in rendered
    assert "base64" not in rendered


def test_existing_container_is_recreated_when_static_security_config_drifts() -> None:
    calls = []
    stale_container = {
        "Config": {
            "Image": "old-image",
            "Labels": {
                "lcsp.repository-sandbox": "true",
                "lcsp.thread-id": DockerSandboxSpec("thread-1").safe_thread_hash,
            },
        },
        "HostConfig": {
            "NetworkMode": "bridge",
            "Privileged": False,
            "PidsLimit": 512,
            "Memory": 2147483648,
            "NanoCpus": 2000000000,
            "SecurityOpt": ["no-new-privileges"],
            "CapDrop": ["ALL"],
            "Binds": None,
        },
        "State": {"Running": True},
    }

    def runner(args, input_bytes, timeout):
        calls.append(list(args))
        if args[1] == "inspect":
            return subprocess.CompletedProcess(
                args,
                0,
                json.dumps([stale_container]).encode("utf-8"),
                b"",
            )
        return subprocess.CompletedProcess(args, 0, b"", b"")

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-1"), runner=runner)
    backend.ensure_running()

    rendered = [" ".join(call) for call in calls]
    assert any("docker rm -f" in call for call in rendered)
    assert any("docker run -d" in call for call in rendered)


def test_manager_cleanup_stale_removes_old_lcsp_sandboxes() -> None:
    calls = []

    def runner(args, input_bytes, timeout):
        calls.append(list(args))
        if args[1:5] == [
            "ps",
            "-aq",
            "--filter",
            "label=lcsp.repository-sandbox=true",
        ]:
            return subprocess.CompletedProcess(args, 0, b"container-old\ncontainer-new\n", b"")
        if args[1:3] == ["inspect", "container-old"]:
            return subprocess.CompletedProcess(
                args,
                0,
                json.dumps(
                    [
                        {
                            "Name": "/lcsp-repository-sandbox-old",
                            "Created": "2020-01-01T00:00:00Z",
                        }
                    ]
                ).encode("utf-8"),
                b"",
            )
        if args[1:3] == ["inspect", "container-new"]:
            return subprocess.CompletedProcess(
                args,
                0,
                json.dumps(
                    [
                        {
                            "Name": "/lcsp-repository-sandbox-new",
                            "Created": "2999-01-01T00:00:00Z",
                        }
                    ]
                ).encode("utf-8"),
                b"",
            )
        return subprocess.CompletedProcess(args, 0, b"", b"")

    manager = DockerSandboxManager(runner=runner)

    assert manager.cleanup_stale(max_age_seconds=3600) == [
        "lcsp-repository-sandbox-old"
    ]
    assert any(call[1:4] == ["rm", "-f", "container-old"] for call in calls)
    assert not any(call[1:4] == ["rm", "-f", "container-new"] for call in calls)


def test_read_paginates_by_lines_like_the_filesystem_tool_contract(
    tmp_path: Path, monkeypatch
) -> None:
    """`offset`/`limit` are line counts; a byte window cut files mid-word and starved the Root."""
    (tmp_path / "service.py").write_text("".join(f"line {n}\n" for n in range(1, 31)))
    monkeypatch.setattr(docker_sandbox, "REPOSITORY_ROOT", str(tmp_path))

    def runner(args, input_bytes, timeout):
        # Run the exact shell command the backend would send to the sandbox, on the host fixture.
        return subprocess.run(["bash", "-lc", args[-1]], capture_output=True, timeout=30)

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-read"), runner=runner)
    backend.ensure_running = lambda: None

    page = backend.read("service.py", offset=10, limit=5)
    assert page.error is None
    assert page.file_data["content"] == "".join(f"line {n}\n" for n in range(11, 16))
    assert (page.start_line, page.end_line, page.total_lines, page.next_offset) == (11, 15, 30, 15)

    whole = backend.read("service.py", offset=0, limit=500)
    assert whole.error is None
    assert whole.file_data["content"] == "".join(f"line {n}\n" for n in range(1, 31))
    assert whole.next_offset is None

    # Old contract kept for existing callers: plain error codes, and an empty file is empty content.
    assert backend.read("missing.txt").error == "file_not_found"
    (tmp_path / "empty.txt").write_text("")
    assert backend.read("empty.txt").file_data["content"] == ""
    assert "exceeds file length" in backend.read("service.py", offset=99).error


def test_large_write_travels_over_stdin_and_stays_exact(tmp_path: Path, monkeypatch) -> None:
    """A tool result evicted into the sandbox is bigger than one exec argument may be (E2BIG)."""
    monkeypatch.setattr(docker_sandbox, "REPOSITORY_ROOT", str(tmp_path))
    argv_sizes: list[int] = []

    def runner(args, input_bytes, timeout):
        argv_sizes.append(max(len(part) for part in args))
        if input_bytes is None:
            return subprocess.run(["bash", "-lc", args[-1]], capture_output=True, timeout=30)
        assert args[-3:] == ["bash", "-l", "-s"] and "-i" in args
        return subprocess.run(["bash", "-l", "-s"], input=input_bytes, capture_output=True, timeout=30)

    backend = DockerSandboxBackend(DockerSandboxSpec("thread-large"), runner=runner)
    backend.ensure_running = lambda: None
    content = "rule text ✓\n" * 40_000  # ~520 KB, ~700 KB once base64-encoded

    result = backend.write("/large_tool_results/call-1", content)

    assert result.error is None
    assert (tmp_path / "large_tool_results" / "call-1").read_text(encoding="utf-8") == content
    assert max(argv_sizes) < docker_sandbox.ARGV_COMMAND_LIMIT


def test_bounded_grep_prioritizes_runtime_before_test_hits(tmp_path, monkeypatch):
    from types import SimpleNamespace

    # Exercise the actual isolated search program with a test directory that
    # dominates the first page. An explicit test query must still find it.
    for folder in ("tests", "core"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "handler.py").write_text("check_input\n" * 4)
    backend = DockerSandboxBackend(DockerSandboxSpec("grep-order"))
    monkeypatch.setattr(docker_sandbox, "_sandbox_path", lambda p: str(tmp_path / p.lstrip("/")))

    def execute(script):
        # Force the unfavorable traversal order independent of filesystem hashing.
        script = script.replace("for current, dirs, files in os.walk(root):",
                                "for current, dirs, files in os.walk(root):\n    dirs.sort(reverse=True)")
        out = subprocess.run(["bash", "-s"], input=script, text=True, capture_output=True, check=True)
        return SimpleNamespace(output=out.stdout, exit_code=out.returncode)

    monkeypatch.setattr(backend, "_exec", execute)
    results = backend.grep("check_input", path="/", max_count=2)
    assert results.truncated and len(results.matches) == 2
    assert all("/core/" in item["path"] for item in results.matches)
    assert len(backend.grep("check_input", path="/tests", max_count=2).matches) == 2
    assert len(backend.grep("check_input", path="/").matches) == 8
