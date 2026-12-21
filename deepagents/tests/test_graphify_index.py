"""Exercise actual shell cache lifecycle with a deterministic offline extractor fixture."""
import hashlib
import json
import shlex
import subprocess
from types import SimpleNamespace

import pytest

from tools.common.capabilities.platform import graphify_index, graphify_runtime
from tools.common.capabilities.platform.graphify_cache import publish_shared_graph, shared_graph_path
from tools.common.capabilities.platform.repository_sandbox import repository_pins_from_context


@pytest.fixture
def cache(tmp_path, monkeypatch):
    monkeypatch.setattr(graphify_runtime, "RUNTIME_ROOT", str(tmp_path / "runtime"))
    count = tmp_path / "count"
    payload = '{"nodes":[],"links":[]}'

    def extractor(identity):
        directory = shlex.quote(identity.output_dir + "/graphify-out")
        graph = shlex.quote(identity.graph_path)
        return (f"mkdir -p {directory} && printf %s {shlex.quote(payload)} > {graph} "
                f"&& echo build >> {shlex.quote(str(count))}")

    monkeypatch.setattr(graphify_index, "graphify_extract_command", extractor)
    return count


def run(identity):
    return subprocess.run(["bash", "-c", graphify_index.graphify_index_command(identity)],
                          capture_output=True, text=True, check=False)


def test_warmup_returns_before_shell_extractor_publishes(cache, tmp_path, monkeypatch):
    from pathlib import Path
    from time import monotonic, sleep

    # Hold extraction behind a file gate to prove the launcher returns while
    # the real shell build is pending. Then verify ordinary reuse succeeds.
    release = tmp_path / "release"
    extractor = graphify_index.graphify_extract_command
    monkeypatch.setattr(
        graphify_index, "graphify_extract_command",
        lambda identity: f"while [ ! -f {shlex.quote(str(release))} ]; do sleep 0.05; done; {extractor(identity)}",
    )

    def execute(command, *, timeout):
        if command.startswith("cat -- "):
            return SimpleNamespace(exit_code=0, output="pin")
        proc = subprocess.run(["bash", "-c", command], capture_output=True, text=True, timeout=2, check=False)
        return SimpleNamespace(exit_code=proc.returncode, output=proc.stdout + proc.stderr)

    try:
        target = graphify_index.warm_graphify_index(SimpleNamespace(execute=execute), ("repository",))
        assert not Path(target.identity.output_dir, "lcsp-graph.sha256").exists()
    finally:
        release.touch()
    receipt = Path(target.identity.output_dir, "lcsp-graph.sha256")
    deadline = monotonic() + 3
    while not receipt.exists() and monotonic() < deadline:
        sleep(0.05)
    assert receipt.is_file()
    assert run(target.identity).stdout.strip() == "LCSP_GRAPHIFY_REUSED"
    assert cache.read_text().splitlines() == ["build"]


def test_real_shell_reuses_verified_graph_and_rebuilds_corrupt_graph(cache):
    from pathlib import Path

    identity = graphify_runtime.graphify_identity(("pin",), multi=False)
    first = run(identity)
    assert (first.returncode, first.stdout.strip()) == (0, "LCSP_GRAPHIFY_INDEXED")
    second = run(identity)
    assert (second.returncode, second.stdout.strip()) == (0, "LCSP_GRAPHIFY_REUSED")
    Path(identity.graph_path).write_text('{"nodes":[1],"links":[]}')
    assert run(identity).stdout.strip() == "LCSP_GRAPHIFY_INDEXED"
    assert cache.read_text().splitlines() == ["build", "build"]


def test_changed_pin_never_reuses_graph(cache):
    first = graphify_runtime.graphify_identity(("a",), multi=False)
    other = graphify_runtime.graphify_identity(("b",), multi=False)
    assert run(first).stdout.strip() == "LCSP_GRAPHIFY_INDEXED"
    assert run(other).stdout.strip() == "LCSP_GRAPHIFY_INDEXED"
    assert first.graph_path != other.graph_path
    assert len(cache.read_text().splitlines()) == 2


def test_failed_extraction_does_not_publish_receipt(cache, monkeypatch):
    from pathlib import Path

    identity = graphify_runtime.graphify_identity(("a",), multi=False)
    monkeypatch.setattr(graphify_index, "graphify_extract_command", lambda _: "false")
    assert run(identity).returncode != 0
    assert not Path(identity.output_dir, "lcsp-graph.sha256").exists()


def test_invalid_graph_does_not_publish_receipt(cache, monkeypatch):
    from pathlib import Path

    identity = graphify_runtime.graphify_identity(("a",), multi=False)
    monkeypatch.setattr(graphify_index, "graphify_extract_command", lambda i: (
        f"mkdir -p {shlex.quote(i.output_dir + '/graphify-out')} && "
        f"printf %s '{{}}' > {shlex.quote(i.graph_path)}"
    ))
    assert run(identity).returncode != 0
    assert not Path(identity.output_dir, "lcsp-graph.sha256").exists()


def test_oversized_graph_fails_closed(cache, monkeypatch):
    monkeypatch.setattr(graphify_index, "MAX_GRAPH_BYTES", 1)
    identity = graphify_runtime.graphify_identity(("a",), multi=False)
    assert run(identity).returncode != 0


def test_large_monorepo_graph_within_limit_is_accepted():
    # Dify (~244 MiB) and larger monorepos require up to 1000 MiB graph.json allowance.
    assert graphify_index.MAX_GRAPH_BYTES >= 1000 * 1024 * 1024


@pytest.mark.parametrize("keys", [(), ("../x",), ("a", "a"), ("", ""), ("a", "")])
def test_invalid_repository_keys_do_not_execute(keys):
    backend = SimpleNamespace(execute=lambda *a, **kw: pytest.fail("unexpected execute"))
    with pytest.raises(graphify_index.GraphifyIndexError):
        graphify_index.ensure_graphify_index(backend, keys)


def test_scalar_pin_context_prepares_the_single_repository_index():
    # Discovery pins one repository from scalar fields only, which carries no repository key.
    pins = repository_pins_from_context({
        "repositorySnapshotId": "snapshot", "repositoryScanJobId": "job", "repositoryCommit": "a" * 40,
    })
    commands = []

    def execute(command, *, timeout):
        commands.append(command)
        return SimpleNamespace(output="pin" if command.startswith("cat --") else "LCSP_GRAPHIFY_INDEXED\n", exit_code=0)

    graphify_index.ensure_graphify_index(SimpleNamespace(execute=execute), tuple(pin.key for pin in pins))
    assert commands[0] == "cat -- /workspace/repository/.lcsp/repository.json"


def test_missing_hydration_marker_fails_closed():
    backend = SimpleNamespace(execute=lambda *a, **kw: SimpleNamespace(output="", exit_code=1))
    with pytest.raises(graphify_index.GraphifyIndexError, match="hydration"):
        graphify_index.ensure_graphify_index(backend, ("a",))


def test_multi_repository_markers_are_read_in_pin_order():
    commands = []

    def execute(command, *, timeout):
        commands.append((command, timeout))
        output = command if command.startswith("cat --") else "LCSP_GRAPHIFY_REUSED\n"
        return SimpleNamespace(output=output, exit_code=0)

    receipt = graphify_index.ensure_graphify_index(SimpleNamespace(execute=execute), ("b", "a"))
    assert receipt.reused and receipt.identity.multi
    assert commands[:2] == [
        ("cat -- /workspace/repositories/b/.lcsp/repository.json", 10),
        ("cat -- /workspace/repositories/a/.lcsp/repository.json", 10),
    ]
    assert receipt.identity == graphify_runtime.graphify_identity(tuple(c[0] for c in commands[:2]), multi=True)
    # The index itself runs without an exec limit, and nothing wraps its lock wait in one.
    assert commands[2][1] == 0 and "flock 9\n" in commands[2][0]


def test_nonzero_index_exit_even_with_success_text_is_rejected():
    def execute(command, *, timeout):
        return SimpleNamespace(output="pin" if timeout == 10 else "LCSP_GRAPHIFY_INDEXED", exit_code=0 if timeout == 10 else 1)

    with pytest.raises(graphify_index.GraphifyIndexError, match="preparation failed"):
        graphify_index.ensure_graphify_index(SimpleNamespace(execute=execute), ("a",))


def test_root_restores_a_shared_graph_only_for_the_same_source_scope(tmp_path, monkeypatch):
    monkeypatch.setenv("LCSP_GRAPHIFY_CACHE_DIR", str(tmp_path / "cache"))
    commit = "a" * 40
    coverage = {"retainedTreeDigest": "b" * 64, "sourcePathPrefix": None}
    payload = b'{"nodes":[],"links":[]}'
    checksum = hashlib.sha256(payload).hexdigest()
    publish_shared_graph(shared_graph_path("owner", commit, coverage), lambda stream: stream.write(payload), checksum)

    class Sandbox:
        def __init__(self, source_coverage):
            self.marker = json.dumps({"commitSha": commit, "sourceCoverage": source_coverage})
            self.uploads = []

        def execute(self, command, *, timeout):
            if command.startswith("cat --") and command.endswith("repository.json"):
                return SimpleNamespace(exit_code=0, output=self.marker)
            if command.startswith("test -f"):
                return SimpleNamespace(exit_code=1, output="")
            restored = command.startswith("set -euo pipefail") and ".restore-" in command
            return SimpleNamespace(exit_code=0, output="LCSP_GRAPHIFY_REUSED" if restored else "LCSP_GRAPHIFY_INDEXED")

        def transfer_graph_file(self, path, stream, *, to_sandbox):
            assert to_sandbox
            self.uploads.append((path, stream.read()))

        def upload_files(self, files):
            self.uploads.extend(files)
            return [SimpleNamespace(error=None)]

    matching = Sandbox(coverage)
    assert graphify_index.ensure_graphify_index(matching, ("repository",), owner_id="owner").reused
    assert [value for _, value in matching.uploads] == [payload, checksum.encode()]

    scoped = Sandbox({**coverage, "sourcePathPrefix": "apps/api"})
    assert not graphify_index.ensure_graphify_index(scoped, ("repository",), owner_id="owner").reused
    assert not scoped.uploads

    other_commit = "c" * 40
    assert shared_graph_path("owner", other_commit, coverage) == shared_graph_path("owner", commit, coverage)
    assert shared_graph_path("owner", other_commit, {**coverage, "retainedTreeDigest": "d" * 64}) != shared_graph_path("owner", commit, coverage)
