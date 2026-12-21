"""Docker-backed sandbox for LCSP repository agent execution."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import json
import os
import posixpath
import shlex
import subprocess
from dataclasses import dataclass
from pathlib import PurePosixPath
from typing import Any, BinaryIO, Callable, Mapping, Sequence

from deepagents.backends.protocol import (
    DeleteResult,
    EditResult,
    ExecuteResponse,
    FileDownloadResponse,
    FileUploadResponse,
    GlobResult,
    GrepResult,
    LsResult,
    SandboxBackendProtocol,
    WriteResult,
)


class DockerSandboxError(RuntimeError):
    """The repository sandbox container could not be created, listed, verified or erased."""


REPOSITORY_ROOT = "/workspace/repository"
# Side-by-side layout of an assessment that pins several repositories (one directory per repository key).
REPOSITORIES_ROOT = "/workspace/repositories"
RUNTIME_ROOT = "/workspace/runtime"
SANDBOX_LABEL = "lcsp.repository-sandbox"
THREAD_LABEL = "lcsp.thread-id"
IMAGE_LABEL = "lcsp.sandbox-image"
DEFAULT_IMAGE = "lcsp-agent-runtime:dev"
DEFAULT_NETWORK = "none"
DEFAULT_CPUS = "2"
DEFAULT_MEMORY = "2g"
# Codebase Memory publishes its index by writing a validated staging database next to the previous
# one, so the cache needs about twice the index. LCSP's own repository has failed with
# `persist_failed` on both former caps: 512m (352 MB index) and 1024m (8.5k files, 704 MB index). The cap is a ceiling, not a reservation:
# usage is still bounded by the container memory limit.
DEFAULT_RUNTIME_TMPFS = "2048m"
DEFAULT_PIDS_LIMIT = "512"
DEFAULT_EXEC_TIMEOUT = 300
# Linux rejects a single exec argument over 128 KiB (MAX_ARG_STRLEN) with E2BIG. `write`/`edit` embed the
# whole file in the command, so a large tool result evicted into the sandbox killed the Root run with
# `OSError: Argument list too long`. Bigger commands travel over stdin instead.
ARGV_COMMAND_LIMIT = 96 * 1024
FORBIDDEN_ENV_PREFIXES = (
    "AWS_",
    "AZURE_",
    "BITBUCKET_",
    "DATABASE_",
    "DOCKER_",
    "GITHUB_",
    "GITLAB_",
    "GOOGLE_",
    "LANGSMITH_",
    "LCSP_API_KEY",
    "NESTJS_API",
    "OPENAI_",
    "PG",
    "POSTGRES_",
)

Runner = Callable[[Sequence[str], bytes | None, int | None], subprocess.CompletedProcess[bytes]]


@dataclass(frozen=True)
class DockerSandboxSpec:
    thread_id: str
    snapshot_key: str = ""
    image: str = DEFAULT_IMAGE
    network: str = DEFAULT_NETWORK
    cpus: str = DEFAULT_CPUS
    memory: str = DEFAULT_MEMORY
    pids_limit: str = DEFAULT_PIDS_LIMIT
    runtime_tmpfs: str = DEFAULT_RUNTIME_TMPFS

    @property
    def safe_thread_hash(self) -> str:
        return hashlib.sha256(self.thread_id.encode("utf-8")).hexdigest()

    @property
    def container_name(self) -> str:
        return f"lcsp-repository-sandbox-{self.safe_thread_hash[:24]}"


class DockerSandboxBackend(SandboxBackendProtocol):
    """Deep Agents sandbox backend backed by one long-lived Docker container."""

    def __init__(
        self,
        spec: DockerSandboxSpec,
        *,
        runner: Runner | None = None,
    ) -> None:
        self.spec = spec
        self._runner = runner or _run_docker

    @property
    def id(self) -> str:
        return self.spec.container_name

    def ensure_running(self) -> None:
        existing = self._inspect()
        if existing:
            if not _container_matches_spec(existing, self.spec):
                self.cleanup()
                self._docker(_create_container_args(self.spec))
                return
            if not existing.get("State", {}).get("Running", False):
                self._docker(["start", self.spec.container_name])
            return
        self._docker(_create_container_args(self.spec))

    def stop(self) -> None:
        self._docker(["stop", "--time", "5", self.spec.container_name], check=False)

    def delete(self, file_path: str) -> DeleteResult:
        path = _sandbox_path(file_path)
        result = self._exec(f"rm -rf -- {shlex.quote(path)}")
        return DeleteResult(
            error=None if result.exit_code == 0 else result.output,
            path=file_path if result.exit_code == 0 else None,
        )

    def cleanup(self) -> None:
        self._docker(["rm", "-f", self.spec.container_name], check=False)

    def ls(self, path: str) -> LsResult:
        """Business purpose:
        List directories and files within the isolated sandbox container.

        Business rules:
        - Must confine operations to permitted sandbox roots without escaping.
        - Runs in isolated Python mode to prevent untrusted repo module shadowing.

        Execution flow:
        1. Resolve and validate container-scoped target path.
        2. Execute isolated directory listing inside container.
        3. Parse JSON entries and return LsResult.

        Failure cases:
        - Non-existent path returns LsResult with error "file_not_found".
        - Execution failures return LsResult with container error output.

        Side effects:
        - Read-only container inspection.
        """
        target = _sandbox_path(path)
        script = (
            "python3 -I - <<'PY'\n"
            "import json, os, sys\n"
            f"path={target!r}\n"
            "if not os.path.exists(path):\n"
            "    print(json.dumps({'error':'file_not_found'})); sys.exit(0)\n"
            "if os.path.isfile(path):\n"
            "    entries=[{'path':path,'is_dir':False}]\n"
            "else:\n"
            "    entries=[{'path':os.path.join(path,name),'is_dir':os.path.isdir(os.path.join(path,name))} for name in sorted(os.listdir(path))]\n"
            "print(json.dumps({'entries': entries}))\n"
            "PY"
        )
        result = self._exec(script)
        payload = _json_payload(result.output)
        if result.exit_code != 0:
            return LsResult(error=result.output)
        if payload.get("error"):
            return LsResult(error=str(payload["error"]))
        return LsResult(entries=payload.get("entries") or [])

    def read(self, file_path: str, offset: int = 0, limit: int = 2000):
        """Business purpose:
        Read bounded line ranges from files within the sandbox container.

        Business rules:
        - Uses 1-indexed line offset and limit according to Filesystem tool contract.
        - Runs in isolated Python mode to eliminate untrusted import shadowing.

        Execution flow:
        1. Resolve container path and line bounds.
        2. Execute isolated reader script inside container.
        3. Decode content or base64 binary and return ReadResult with window metadata.

        Failure cases:
        - Missing file returns file_not_found error.
        - Directory target returns is_directory error.

        Side effects:
        - Read-only container file access.
        """
        # offset/limit are LINE counts in the Filesystem tool contract (a byte window cut files mid-word
        # and exhausted the Root's budget). Content stays exact and errors stay plain codes; the window
        # metadata lets the tool tell the model where to continue. ponytail: no byte cap on one page.
        path = _sandbox_path(file_path)
        script = (
            "python3 -I - <<'PY'\n"
            "import base64, io, json, os\n"
            f"path={path!r}; offset=max({offset!r},0); limit={limit!r}\n"
            "if not os.path.exists(path):\n"
            "    print(json.dumps({'error':'file_not_found'})); raise SystemExit\n"
            "if os.path.isdir(path):\n"
            "    print(json.dumps({'error':'is_directory'})); raise SystemExit\n"
            "data=open(path,'rb').read()\n"
            "try:\n"
            "    lines=io.StringIO(data.decode('utf-8')).readlines()\n"
            "except UnicodeDecodeError:\n"
            "    print(json.dumps({'file_data': {'content': base64.b64encode(data).decode('ascii'), 'encoding': 'base64'}})); raise SystemExit\n"
            "total=len(lines)\n"
            "if limit <= 0:\n"
            "    print(json.dumps({'file_data': {'content': '', 'encoding': 'utf-8'}, 'no_lines_requested': True})); raise SystemExit\n"
            "if total and offset >= total:\n"
            "    print(json.dumps({'error': f'Line offset {offset} exceeds file length ({total} lines)'})); raise SystemExit\n"
            "end=min(offset+limit, total)\n"
            "page={'file_data': {'content': ''.join(lines[offset:end]), 'encoding': 'utf-8'}}\n"
            "if end > offset:\n"
            "    page.update(total_lines=total, start_line=offset+1, end_line=end, next_offset=end if end < total else None)\n"
            "print(json.dumps(page))\n"
            "PY"
        )
        result = self._exec(script)
        from deepagents.backends.protocol import ReadResult

        payload = _json_payload(result.output)
        if result.exit_code != 0:
            return ReadResult(error=result.output)
        if payload.get("error"):
            return ReadResult(error=str(payload["error"]))
        window = {
            key: payload.get(key)
            for key in ("total_lines", "start_line", "end_line", "next_offset", "no_lines_requested")
            if payload.get(key) is not None
        }
        return ReadResult(file_data=payload.get("file_data"), **window)

    def write(self, file_path: str, content: str) -> WriteResult:
        """Business purpose:
        Write content to a file inside the isolated sandbox container.

        Business rules:
        - Automatically creates parent directories when writing.
        - Confined to authorized sandbox roots (/workspace/repository, /workspace/repositories, /workspace/runtime, /tmp).
        - Executes with isolated Python to prevent malicious repository module shadowing.

        Execution flow:
        1. Validate and resolve container target path.
        2. Base64-encode content and transmit via isolated container script.
        3. Write file and verify completion.

        Failure cases:
        - Path escapes return ValueError; write failures return WriteResult with error.

        Side effects:
        - Creates or overwrites container file at specified path.
        """
        path = _sandbox_path(file_path)
        encoded = base64.b64encode(content.encode("utf-8"))
        script = (
            "python3 -I - <<'PY'\n"
            "import base64, os\n"
            f"path={path!r}; data={encoded!r}\n"
            "os.makedirs(os.path.dirname(path), exist_ok=True)\n"
            "open(path,'wb').write(base64.b64decode(data))\n"
            "PY"
        )
        result = self._exec(script)
        return WriteResult(
            error=None if result.exit_code == 0 else result.output,
            path=file_path if result.exit_code == 0 else None,
        )

    def edit(
        self,
        file_path: str,
        old_string: str,
        new_string: str,
        replace_all: bool = False,
    ) -> EditResult:
        """Business purpose:
        Perform targeted string replacement inside a sandbox file.

        Business rules:
        - Validates existence of target string before modifying.
        - Runs with isolated Python to prevent repository import shadowing.

        Execution flow:
        1. Resolve target file path in sandbox.
        2. Read file content and verify old_string exists.
        3. Perform replacement and write updated content back.

        Failure cases:
        - Target string not found returns old_string_not_found error.

        Side effects:
        - Modifies target file content in container.
        """
        path = _sandbox_path(file_path)
        script = (
            "python3 -I - <<'PY'\n"
            "import json, pathlib\n"
            f"path=pathlib.Path({path!r}); old={old_string!r}; new={new_string!r}; replace_all={replace_all!r}\n"
            "text=path.read_text(encoding='utf-8')\n"
            "count=text.count(old)\n"
            "if count == 0:\n"
            "    print(json.dumps({'occurrences': 0, 'error': 'old_string_not_found'})); raise SystemExit\n"
            "updated=text.replace(old, new) if replace_all else text.replace(old, new, 1)\n"
            "path.write_text(updated, encoding='utf-8')\n"
            "print(json.dumps({'occurrences': count if replace_all else 1}))\n"
            "PY"
        )
        result = self._exec(script)
        payload = _json_payload(result.output)
        if result.exit_code != 0 and not payload:
            return EditResult(error=result.output)
        if payload.get("error"):
            return EditResult(error=str(payload["error"]), occurrences=payload.get("occurrences"))
        return EditResult(path=file_path, occurrences=payload.get("occurrences"))

    def grep(
        self,
        pattern: str,
        path: str | None = None,
        glob: str | None = None,
        *,
        max_count: int | None = None,
    ) -> GrepResult:
        """Business purpose:
        Search for text patterns across files in the sandbox container.

        Business rules:
        - Excludes .git directory and obeys max_count match limit.
        - Runs in isolated Python mode to prevent repo module shadowing.

        Execution flow:
        1. Resolve target search root in container.
        2. Walk files matching glob pattern and search lines for pattern.
        3. Fill bounded pages with implementation hits before nested tests, preserving explicit test searches.

        Failure cases:
        - Non-zero execution exit code returns GrepResult with error.

        Side effects:
        - Read-only search across container files.
        """
        target = _sandbox_path(path or "/")
        script = (
            "python3 -I - <<'PY'\n"
            "import fnmatch, json, os\n"
            f"needle={pattern!r}; root={target!r}; glob_pat={glob!r}; max_count={max_count!r}\n"
            # os.walk may enumerate a test tree first. Defer its bounded hits so a
            # full test page cannot conceal production matches from Root or researchers.
            "matches=[]; tests=[]\n"
            "for current, dirs, files in os.walk(root):\n"
            "    dirs[:] = [d for d in dirs if d not in {'.git'}]\n"
            "    for name in files:\n"
            "        path=os.path.join(current,name)\n"
            "        rel=os.path.relpath(path, root)\n"
            "        if glob_pat and not fnmatch.fnmatch(rel, glob_pat):\n"
            "            continue\n"
            "        bucket=tests if max_count and not glob_pat and {'test','tests','__tests__'}.intersection(rel.split('/')[:-1]) else matches\n"
            "        if bucket is tests and len(tests) >= max_count: continue\n"
            "        try:\n"
            "            lines=open(path, encoding='utf-8', errors='ignore').read().splitlines()\n"
            "        except OSError:\n"
            "            continue\n"
            "        for idx,line in enumerate(lines, 1):\n"
            "            if needle in line:\n"
            "                bucket.append({'path': path, 'line': idx, 'text': line})\n"
            "                if bucket is tests and len(tests) >= max_count: break\n"
            "                if max_count and len(matches) >= max_count:\n"
            "                    print(json.dumps({'matches': matches, 'truncated': True})); raise SystemExit\n"
            "hits=matches+tests\n"
            "print(json.dumps({'matches': hits[:max_count], 'truncated': bool(max_count and len(hits)>=max_count)}))\n"
            "PY"
        )
        result = self._exec(script)
        payload = _json_payload(result.output)
        if result.exit_code != 0:
            return GrepResult(error=result.output, truncated=False)
        return GrepResult(
            matches=payload.get("matches") or [],
            truncated=bool(payload.get("truncated", False)),
        )

    def glob(self, pattern: str, path: str | None = None) -> GlobResult:
        """Business purpose:
        Find files matching a glob pattern inside the sandbox container.

        Business rules:
        - Enforces maximum match limit of 10,000 files.
        - Runs in isolated Python mode to prevent untrusted repo code shadowing.

        Execution flow:
        1. Resolve search root in container.
        2. Evaluate glob pattern and collect matching paths.
        3. Return GlobResult with path and directory entries.

        Failure cases:
        - Execution failures return GlobResult with error output.

        Side effects:
        - Read-only search within container filesystem.
        """
        target = _sandbox_path(path or "/")
        script = (
            "python3 -I - <<'PY'\n"
            "import glob, json, os\n"
            f"root={target!r}; pattern={pattern!r}\n"
            "matches=[]\n"
            "for path in sorted(glob.glob(os.path.join(root, pattern), recursive=True))[:10000]:\n"
            "    matches.append({'path': path, 'is_dir': os.path.isdir(path)})\n"
            "print(json.dumps({'matches': matches}))\n"
            "PY"
        )
        result = self._exec(script)
        payload = _json_payload(result.output)
        if result.exit_code != 0:
            return GlobResult(error=result.output)
        return GlobResult(matches=payload.get("matches") or [])

    def upload_files(self, files: list[tuple[str, bytes]]) -> list[FileUploadResponse]:
        responses: list[FileUploadResponse] = []
        for path, content in files:
            target = _sandbox_path(path)
            script = (
                "import os, sys\n"
                "path=sys.argv[1]\n"
                "os.makedirs(os.path.dirname(path), exist_ok=True)\n"
                "open(path,'wb').write(sys.stdin.buffer.read())\n"
            )
            self.ensure_running()
            result = self._docker(
                [
                    "exec",
                    "-i",
                    "--workdir",
                    REPOSITORY_ROOT,
                    self.spec.container_name,
                    "python",
                    "-c",
                    script,
                    target,
                ],
                check=False,
                timeout=DEFAULT_EXEC_TIMEOUT,
                input_bytes=content,
            )
            output = (result.stdout + result.stderr).decode(
                "utf-8",
                errors="replace",
            )
            responses.append(
                FileUploadResponse(
                    path=path,
                    error=None if result.returncode == 0 else output,
                )
            )
        return responses

    def transfer_graph_file(self, path: str, stream: BinaryIO, *, to_sandbox: bool) -> None:
        """Business purpose: Move an index between private worker storage and one sandbox.
        Business rules:
        - Only runtime Graphify files can participate; graph bytes bypass tool output.
        Execution flow: 1. Validate the target. 2. Stream the file through Docker without buffering it in worker RAM.
        Failure cases:
        - Docker and transfer failures raise so the optional cache path can fall back.
        Side effects:
        - Reads an index or writes a temporary upload in this sandbox.
        """
        target = _sandbox_path(path)
        if not target.startswith(f"{RUNTIME_ROOT}/graphify/"):
            raise ValueError("Graph transfer requires a Graphify runtime path")
        self.ensure_running()
        # docker cp cannot reliably address tmpfs mounts. Stream directly through
        # docker exec and do not put graph contents into the worker's stdout or logs.
        argv = ["docker", "exec"]
        if to_sandbox:
            argv += ["-i", self.spec.container_name, "bash", "-c", f"cat > {shlex.quote(target)}"]
            subprocess.run(argv, stdin=stream, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           check=True, timeout=DEFAULT_EXEC_TIMEOUT)
        else:
            argv += [self.spec.container_name, "cat", "--", target]
            subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.DEVNULL,
                           check=True, timeout=DEFAULT_EXEC_TIMEOUT)

    def download_files(self, paths: list[str]) -> list[FileDownloadResponse]:
        responses: list[FileDownloadResponse] = []
        for path in paths:
            target = _sandbox_path(path)
            script = f"base64 -w0 -- {shlex.quote(target)}"
            result = self._exec(script)
            if result.exit_code != 0:
                responses.append(FileDownloadResponse(path=path, error=result.output))
                continue
            responses.append(
                FileDownloadResponse(path=path, content=base64.b64decode(result.output))
            )
        return responses

    def execute(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        return self._exec(command, timeout=timeout)

    def _exec(self, command: str, *, timeout: int | None = None) -> ExecuteResponse:
        """Business purpose: Run one command inside this thread's repository sandbox.

        Business rules:
        - Without a timeout the default limit applies; 0 removes the limit, as deepagents sandboxes define it.
        - A command too long for the argument vector is passed on stdin instead.

        Execution flow:
        1. Make sure the sandbox container is running.
        2. Run the command in a login shell at the repository root and merge its output streams.

        Failure cases:
        - A failing command returns its exit code; an exceeded limit raises from the Docker runner.

        Side effects:
        - Executes the command in the sandbox container.
        """
        self.ensure_running()
        script = command.encode("utf-8")
        limit = DEFAULT_EXEC_TIMEOUT if timeout is None else (timeout or None)
        if len(script) > ARGV_COMMAND_LIMIT:
            args = ["exec", "-i", "--workdir", REPOSITORY_ROOT, self.spec.container_name, "bash", "-l", "-s"]
            result = self._docker(args, check=False, timeout=limit, input_bytes=script)
        else:
            args = ["exec", "--workdir", REPOSITORY_ROOT, self.spec.container_name, "bash", "-lc", command]
            result = self._docker(args, check=False, timeout=limit)
        output = (result.stdout + result.stderr).decode("utf-8", errors="replace")
        return ExecuteResponse(output=output, exit_code=result.returncode)

    def _inspect(self) -> dict[str, Any] | None:
        result = self._docker(
            ["inspect", self.spec.container_name],
            check=False,
            timeout=10,
        )
        if result.returncode != 0:
            return None
        payload = json.loads(result.stdout.decode("utf-8"))
        return payload[0] if payload else None

    def _docker(
        self,
        args: Sequence[str],
        *,
        check: bool = True,
        timeout: int | None = None,
        input_bytes: bytes | None = None,
    ) -> subprocess.CompletedProcess[bytes]:
        """Business purpose: Run one Docker CLI command for this thread's repository sandbox and surface its failure as a platform error the Root run can classify.

        Business rules:
        - Every sandbox operation goes through the injected runner, so the same Docker invocation path serves production and tests.
        - By default a non-zero exit is a failure; callers that expect and handle non-zero exits (probing, inspecting, executing user commands) opt out with check=False and read the exit code themselves.
        - A failure is reported as DockerSandboxError, never a bare RuntimeError, so the run is reported as the repository sandbox being unavailable.

        Execution flow:
        1. Invoke docker with the given arguments, optional stdin bytes and timeout through the runner.
        2. When checking is enabled and the exit code is non-zero, build the failure message from the command output, or from the command line when it produced none.
        3. Raise DockerSandboxError with that message; otherwise return the completed process unchanged.

        Failure cases:
        - A non-zero Docker exit with check enabled raises DockerSandboxError; with check disabled the result is returned and the caller decides.

        Side effects:
        - Executes the Docker CLI, which may create, change, execute in or remove the sandbox container depending on the arguments; it writes no application state and sends no notifications.
        """
        result = self._runner(["docker", *args], input_bytes, timeout)
        if check and result.returncode != 0:
            output = (result.stdout + result.stderr).decode("utf-8", errors="replace")
            raise DockerSandboxError(output or f"docker {' '.join(args)} failed")
        return result


class DockerSandboxManager:
    """Resolve, reuse, stop and delete deterministic per-thread containers."""

    def __init__(self, *, runner: Runner | None = None) -> None:
        self._runner = runner

    def resolve(self, config: object | None) -> DockerSandboxBackend:
        spec = sandbox_spec_from_config(config)
        backend = DockerSandboxBackend(spec, runner=self._runner)
        backend.ensure_running()
        return backend

    def stop(self, thread_id: str) -> None:
        DockerSandboxBackend(DockerSandboxSpec(thread_id), runner=self._runner).stop()

    def delete(self, thread_id: str) -> None:
        DockerSandboxBackend(DockerSandboxSpec(thread_id), runner=self._runner).cleanup()

    def erase(self, thread_id: str) -> None:
        """Business purpose: Permanently erase the repository sandbox of one assessment thread, proving the repository content is really gone before reporting success.

        Verified, idempotent erasure; a failed Docker command cannot report success.

        Business rules:
        - Erasure is idempotent: a thread with no sandbox container is already erased and succeeds silently.
        - Only a container that this platform created for exactly this thread may be removed: its name, the LCSP sandbox label and the thread-hash label must match, and it must have no host mounts. Anything else is not ours to delete.
        - Success is claimed only after a second lookup confirms the container no longer exists, so a failed Docker command can never be reported as erased.

        Execution flow:
        1. Derive the deterministic container name for the thread and look it up by exact name.
        2. Return immediately when no container exists.
        3. Inspect the container and verify its name, sandbox label, thread-hash label and absence of mounts.
        4. Force-remove the container.
        5. Look the container up again and require that it is gone.

        Failure cases:
        - Any failed Docker command, or a container whose ownership cannot be verified, raises DockerSandboxError and nothing is removed in the unverified case.
        - A container that still exists after removal raises DockerSandboxError ("erasure did not complete") so callers retry rather than assume erasure.

        Side effects:
        - Executes Docker ps, inspect and rm commands; force-removing the container destroys the repository snapshot and runtime state held in it. No database writes or notifications.
        """
        spec = DockerSandboxSpec(thread_id)
        backend = DockerSandboxBackend(spec, runner=self._runner)
        ids = backend._docker(["ps", "-aq", "--filter", f"name=^/{spec.container_name}$"]).stdout.split()
        if not ids:
            return
        container = json.loads(backend._docker(["inspect", spec.container_name]).stdout)[0]
        labels = container.get("Config", {}).get("Labels") or {}
        if (container.get("Name", "").lstrip("/") != spec.container_name
                or labels.get(SANDBOX_LABEL) != "true" or labels.get(THREAD_LABEL) != spec.safe_thread_hash
                or container.get("Mounts")):
            raise DockerSandboxError("Assessment sandbox ownership is not verified")
        backend._docker(["rm", "-f", spec.container_name])
        if backend._docker(["ps", "-aq", "--filter", f"name=^/{spec.container_name}$"]).stdout.strip():
            raise DockerSandboxError("Assessment sandbox erasure did not complete")

    def cleanup_stale(self, *, max_age_seconds: int) -> list[str]:
        """Business purpose: Reclaim host resources by removing LCSP repository sandboxes that outlived their useful life, so abandoned assessments do not keep customer repository copies or containers around.

        Business rules:
        - Only containers carrying the LCSP repository sandbox label are considered; unrelated containers are never touched.
        - A sandbox is stale when its age is at least max_age_seconds; max_age_seconds must not be negative.
        - Containers that cannot be inspected or whose creation time cannot be parsed are skipped rather than deleted, since age is unknown.
        - Listing failures are fatal, but per-container problems must not stop the sweep of the others.

        Execution flow:
        1. Reject a negative max_age_seconds.
        2. List all containers labelled as LCSP repository sandboxes.
        3. For each container, inspect it and read its creation timestamp, skipping it when either is unavailable.
        4. Force-remove each container whose age reaches the threshold and record its name.
        5. Return the names of the removed sandboxes.

        Failure cases:
        - A negative max_age_seconds raises ValueError before any Docker call.
        - A failed listing command raises DockerSandboxError with the Docker output.
        - Per-container inspect failures and unparsable timestamps are skipped silently, and a failed removal is not reported as an error.

        Side effects:
        - Executes Docker ps, inspect and rm commands, destroying stale sandboxes; no database writes, auditing or notifications. The returned names let the caller log what was reclaimed.
        """
        if max_age_seconds < 0:
            raise ValueError("max_age_seconds must be non-negative")
        result = (self._runner or _run_docker)(
            [
                "docker",
                "ps",
                "-aq",
                "--filter",
                f"label={SANDBOX_LABEL}=true",
            ],
            None,
            30,
        )
        if result.returncode != 0:
            output = (result.stdout + result.stderr).decode("utf-8", errors="replace")
            raise DockerSandboxError(output or "failed to list LCSP repository sandboxes")
        deleted: list[str] = []
        now = datetime.now(timezone.utc)
        for container_id in result.stdout.decode("utf-8").splitlines():
            container_id = container_id.strip()
            if not container_id:
                continue
            inspect = (self._runner or _run_docker)(
                ["docker", "inspect", container_id],
                None,
                10,
            )
            if inspect.returncode != 0:
                continue
            payload = json.loads(inspect.stdout.decode("utf-8"))
            container = payload[0] if payload else {}
            created = _parse_docker_timestamp(str(container.get("Created") or ""))
            if created is None:
                continue
            if (now - created).total_seconds() >= max_age_seconds:
                name = str(container.get("Name") or container_id).lstrip("/")
                (self._runner or _run_docker)(
                    ["docker", "rm", "-f", container_id],
                    None,
                    30,
                )
                deleted.append(name)
        return deleted


def sandbox_spec_from_config(config: object | None) -> DockerSandboxSpec:
    """Business purpose: Decide which isolated sandbox an assessment run gets, by deriving its identity and resource limits from the run configuration.

    Business rules:
    - A sandbox belongs to exactly one thread, so configurable.thread_id is mandatory; without it there is no way to isolate one customer's repository from another's.
    - The snapshot key is a hash of the assessment, snapshot, scan job and commit identifiers, so a sandbox is reused only for the same repository snapshot.
    - Image, network, CPU, memory, PID and tmpfs limits come from LCSP_REPOSITORY_SANDBOX_* environment settings with safe platform defaults, never from customer input.

    Execution flow:
    1. Read the configurable section of the run config.
    2. Require a non-blank thread_id.
    3. Derive the snapshot key from the snapshot identifiers.
    4. Build the sandbox spec from the thread, snapshot key and the environment-driven limits.

    Failure cases:
    - A missing or blank thread_id raises DockerSandboxError, which the runner reports as the repository sandbox being unavailable.

    Side effects:
    - Read-only: it reads the run config and process environment and creates an in-memory spec; no container is started and nothing is persisted.
    """
    configurable = _configurable(config)
    thread_id = str(configurable.get("thread_id") or "").strip()
    if not thread_id:
        raise DockerSandboxError("LCSP repository sandbox requires configurable.thread_id")
    snapshot_key = _snapshot_key(configurable)
    return DockerSandboxSpec(
        thread_id=thread_id,
        snapshot_key=snapshot_key,
        image=os.getenv("LCSP_REPOSITORY_SANDBOX_IMAGE", DEFAULT_IMAGE),
        network=os.getenv("LCSP_REPOSITORY_SANDBOX_NETWORK", DEFAULT_NETWORK),
        cpus=os.getenv("LCSP_REPOSITORY_SANDBOX_CPUS", DEFAULT_CPUS),
        memory=os.getenv("LCSP_REPOSITORY_SANDBOX_MEMORY", DEFAULT_MEMORY),
        pids_limit=os.getenv("LCSP_REPOSITORY_SANDBOX_PIDS_LIMIT", DEFAULT_PIDS_LIMIT),
        runtime_tmpfs=os.getenv("LCSP_REPOSITORY_SANDBOX_RUNTIME_TMPFS", DEFAULT_RUNTIME_TMPFS),
    )


def _create_container_args(spec: DockerSandboxSpec) -> list[str]:
    """Business purpose: Build the arguments of the isolated container that holds one assessment thread repositories.

    Business rules:
    - The container is unprivileged, network-restricted and resource-bounded.
    - The single-repository root and the multi-repository root are separate in-memory mounts, the latter sized for twice the single-repository budget.
    - Runtime state lives in its own mount.

    Execution flow:
    1. Compose the startup command that prepares every sandbox root.
    2. Add the isolation, environment and mount arguments.

    Failure cases:
    - No failure path: the arguments are plain data validated by the container runtime.

    Side effects:
    - Pure computation: it reads no sandbox state and writes nothing.
    """
    command = (
        f"mkdir -p {shlex.quote(REPOSITORY_ROOT)} {shlex.quote(REPOSITORIES_ROOT)} {shlex.quote(RUNTIME_ROOT)} "
        f"{shlex.quote(RUNTIME_ROOT + '/home')} "
        f"{shlex.quote(RUNTIME_ROOT + '/cache')} "
        f"{shlex.quote(RUNTIME_ROOT + '/graphify')} /tmp "
        "&& exec sleep infinity"
    )
    return [
        "run",
        "-d",
        "--name",
        spec.container_name,
        # Reap orphaned subprocesses to protect the sandbox PID budget.
        "--init",
        "--label",
        f"{SANDBOX_LABEL}=true",
        "--label",
        f"{THREAD_LABEL}={spec.safe_thread_hash}",
        "--label",
        f"{IMAGE_LABEL}={spec.image}",
        "--network",
        spec.network,
        "--cpus",
        spec.cpus,
        "--memory",
        spec.memory,
        "--pids-limit",
        spec.pids_limit,
        "--security-opt",
        "no-new-privileges",
        "--cap-drop",
        "ALL",
        "--user",
        "1000:1000",
        "--env",
        f"HOME={RUNTIME_ROOT}/home",
        "--env",
        f"XDG_CACHE_HOME={RUNTIME_ROOT}/cache",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,noexec,mode=1777,size=256m",
        "--tmpfs",
        f"/workspace/runtime:rw,nosuid,nodev,mode=1777,size={spec.runtime_tmpfs}",
        "--tmpfs",
        "/workspace/repository:rw,nosuid,nodev,mode=1777,size=2048m",
        "--tmpfs",
        # A set of repositories may use up to twice the single-repository budget (decision D5).
        f"{REPOSITORIES_ROOT}:rw,nosuid,nodev,mode=1777,size=4096m",
        "--entrypoint",
        "bash",
        spec.image,
        "-lc",
        command,
    ]


def _container_matches_spec(container: Mapping[str, Any], spec: DockerSandboxSpec) -> bool:
    config = container.get("Config") if isinstance(container.get("Config"), Mapping) else {}
    host_config = (
        container.get("HostConfig")
        if isinstance(container.get("HostConfig"), Mapping)
        else {}
    )
    labels = config.get("Labels") if isinstance(config.get("Labels"), Mapping) else {}
    if labels.get(IMAGE_LABEL) != spec.image:
        return False
    if labels.get(SANDBOX_LABEL) != "true":
        return False
    if labels.get(THREAD_LABEL) != spec.safe_thread_hash:
        return False
    if host_config.get("Privileged"):
        return False
    if host_config.get("NetworkMode") != spec.network:
        return False
    if str(host_config.get("PidsLimit")) != spec.pids_limit:
        return False
    if str(host_config.get("Memory")) != str(_memory_bytes(spec.memory)):
        return False
    expected_nano_cpus = _nano_cpus(spec.cpus)
    if expected_nano_cpus is not None and host_config.get("NanoCpus") != expected_nano_cpus:
        return False
    security_opts = set(host_config.get("SecurityOpt") or [])
    cap_drop = set(host_config.get("CapDrop") or [])
    binds = host_config.get("Binds") or []
    return (
        any(str(opt).startswith("no-new-privileges") for opt in security_opts)
        and "ALL" in cap_drop
        and not binds
    )


def _nano_cpus(cpus: str) -> int | None:
    try:
        return int(float(cpus) * 1_000_000_000)
    except ValueError:
        return None


def _memory_bytes(memory: str) -> int | None:
    value = memory.strip().lower()
    units = {"k": 1024, "m": 1024**2, "g": 1024**3}
    try:
        if value[-1] in units:
            return int(float(value[:-1]) * units[value[-1]])
        return int(value)
    except (ValueError, IndexError):
        return None


def _parse_docker_timestamp(value: str) -> datetime | None:
    if not value:
        return None
    normalized = value.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _sandbox_path(path: str) -> str:
    """Business purpose: Confine every file operation to the sandbox roots.

    Business rules:
    - Only the repository roots (single and multi-repository), the runtime root and temporary storage are addressable.
    - Traversal and home-directory components are refused; any other path is resolved inside the single-repository root.

    Execution flow:
    1. Reject escaping components.
    2. Normalise the path and return it when it already lies in an allowed root, otherwise resolve it under the repository root.

    Failure cases:
    - A path that tries to escape the workspace raises ValueError before any container command runs.

    Side effects:
    - Pure computation: it reads no sandbox state and writes nothing.
    """
    value = path.strip() or "/"
    pure = PurePosixPath(value)
    parts = pure.parts[1:] if pure.is_absolute() else pure.parts
    if any(part in {"..", "~"} for part in parts):
        raise ValueError("sandbox paths cannot escape the container workspace")
    normalized = posixpath.normpath(
        "/" + "/".join(part for part in parts if part not in {"", "."})
    )
    if normalized == "/":
        return REPOSITORY_ROOT
    if normalized == "/tmp" or normalized.startswith("/tmp/"):
        return normalized
    for allowed_root in (REPOSITORY_ROOT, REPOSITORIES_ROOT, RUNTIME_ROOT):
        if normalized == allowed_root or normalized.startswith(f"{allowed_root}/"):
            return normalized
    return posixpath.normpath(posixpath.join(REPOSITORY_ROOT, normalized.lstrip("/")))


def _configurable(config: object | None) -> Mapping[str, Any]:
    if isinstance(config, Mapping):
        value = config.get("configurable")
        return value if isinstance(value, Mapping) else config
    return {}


def _snapshot_key(configurable: Mapping[str, Any]) -> str:
    pieces = [
        str(configurable.get("assessment_id") or ""),
        str(configurable.get("snapshot_id") or ""),
        str(configurable.get("scan_job_id") or ""),
        str(configurable.get("commit_sha") or ""),
    ]
    return hashlib.sha256("\0".join(pieces).encode("utf-8")).hexdigest()


def _json_payload(output: str) -> dict[str, Any]:
    try:
        payload = json.loads(output.strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _run_docker(
    args: Sequence[str],
    input_bytes: bytes | None,
    timeout: int | None,
) -> subprocess.CompletedProcess[bytes]:
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(FORBIDDEN_ENV_PREFIXES)
    }
    return subprocess.run(
        list(args),
        input=input_bytes,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        check=False,
        env=env,
    )


__all__ = [
    "DEFAULT_IMAGE",
    "DockerSandboxBackend",
    "DockerSandboxManager",
    "DockerSandboxSpec",
    "REPOSITORIES_ROOT",
    "REPOSITORY_ROOT",
    "RUNTIME_ROOT",
    "sandbox_spec_from_config",
]
