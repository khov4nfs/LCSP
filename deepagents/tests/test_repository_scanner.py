from __future__ import annotations

import json
import time
import unicodedata
from pathlib import Path
from types import SimpleNamespace

import pytest

from tools.common.capabilities.platform import repository_scanner
from tools.common.capabilities.platform.repository_scanner import (
    SCANNER_VERSION,
    RepositoryScanner,
    compute_profile_digest,
    ensure_repository_profile,
    scan_repository_workspace,
    validate_repository_profile_error,
)


def test_small_python_fixture(tmp_path: Path) -> None:
    req_file = tmp_path / "requirements.txt"
    req_file.write_text(
        "# Core service dependencies\n"
        "fastapi>=0.100.0\n"
        "psycopg2>=2.9.0\n"
        "\n"
        "# Testing\n"
        "pytest>=7.0.0\n",
        encoding="utf-8",
    )
    main_py = tmp_path / "main.py"
    main_py.write_text("import fastapi\n", encoding="utf-8")

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-py-1",
        commit_sha="132b5d796b32bf2f4454990b64df7d0435e28161",
    )

    assert profile["repositoryId"] == "repo-py-1"
    assert profile["commitSha"] == "132b5d796b32bf2f4454990b64df7d0435e28161"
    assert profile["scannerVersion"] == SCANNER_VERSION
    assert profile["contentDigest"].startswith("sha256:")

    # Languages
    langs = {item["language"]: item["fileCount"] for item in profile["languages"]}
    assert langs.get("Python") == 1

    # Manifests
    manifest_paths = [m["path"] for m in profile["manifests"]]
    assert "requirements.txt" in manifest_paths
    req_manifest = next(m for m in profile["manifests"] if m["path"] == "requirements.txt")
    dep_names = {d["name"]: d["line"] for d in req_manifest["dependencies"]}
    assert dep_names["fastapi"] == 2
    assert dep_names["psycopg2"] == 3
    assert dep_names["pytest"] == 6

    # Frameworks
    fw_names = {f["name"]: f["category"] for f in profile["frameworks"]}
    assert fw_names.get("FastAPI") == "WEB_FRAMEWORK"
    assert fw_names.get("PostgreSQL Client (psycopg2)") == "DATABASE_CLIENT"
    assert fw_names.get("Pytest") == "TESTING"

    # Candidate facts
    facts = profile["candidateFacts"]
    assert len(facts) >= 2
    for fact in facts:
        assert fact["kind"] == "FACT"
        assert fact["authority"] == "EVIDENCE_CITED"
        assert fact["evidence"]["path"] == "requirements.txt"
        assert fact["evidence"]["excerptSha256"].startswith("sha256:")
        # Invariant: Never infer operator or jurisdiction
        assert "operator" not in fact["statement"].lower()
        assert "jurisdiction" not in fact["statement"].lower()


def test_package_json_classifies_ai_dependencies_without_runtime_overclaim(
    tmp_path: Path,
) -> None:
    package_json = tmp_path / "package.json"
    package_json.write_text(
        json.dumps(
            {
                "name": "ai-web-app",
                "dependencies": {
                    "openai": "^4.0.0",
                    "@anthropic-ai/sdk": "^0.30.0",
                    "@google/genai": "^1.0.0",
                    "@ai-sdk/openai": "^1.0.0",
                    "ai": "^4.0.0",
                    "langchain": "^0.3.0",
                    "@tensorflow/tfjs": "^4.0.0",
                    "@huggingface/transformers": "^3.0.0",
                    "unlisted-ai-helper": "^1.0.0",
                    "torch": "^1.0.0",
                },
            },
            indent=2,
        ),
        encoding="utf-8",
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-ai-js-1",
        commit_sha="1" * 40,
    )

    frameworks = {item["name"]: item for item in profile["frameworks"]}
    assert frameworks["OpenAI SDK"]["category"] == "AI_PROVIDER_SDK"
    assert frameworks["Anthropic SDK"]["category"] == "AI_PROVIDER_SDK"
    assert frameworks["Google Gen AI SDK"]["category"] == "AI_PROVIDER_SDK"
    assert frameworks["Vercel AI SDK OpenAI Provider"]["category"] == "AI_PROVIDER_SDK"
    assert frameworks["Vercel AI SDK"]["category"] == "AI_ORCHESTRATION"
    assert frameworks["LangChain"]["category"] == "AI_ORCHESTRATION"
    assert frameworks["TensorFlow.js"]["category"] == "ML_FRAMEWORK"
    assert frameworks["Transformers.js"]["category"] == "ML_FRAMEWORK"
    assert all(item["name"] != "unlisted-ai-helper" for item in profile["frameworks"])
    assert all(item["name"] != "PyTorch" for item in profile["frameworks"])

    manifest = profile["manifests"][0]
    dependency_lines = {item["name"]: item["line"] for item in manifest["dependencies"]}
    assert frameworks["OpenAI SDK"]["line"] == dependency_lines["openai"]
    assert frameworks["Anthropic SDK"]["line"] == dependency_lines["@anthropic-ai/sdk"]

    ai_facts = [
        fact
        for fact in profile["candidateFacts"]
        if "AI_" in fact["statement"] or "ML_FRAMEWORK" in fact["statement"]
    ]
    assert len(ai_facts) == 8
    for fact in ai_facts:
        statement = fact["statement"].lower()
        assert "manifest declares" in statement
        assert "does not establish runtime ai use" in statement
        assert "uses ai in production" not in statement
        assert "reachable" not in statement
        assert fact["evidence"]["path"] == "package.json"
        assert fact["evidence"]["startLine"] == fact["evidence"]["endLine"]


def test_python_manifests_classify_ai_and_ml_dependencies(tmp_path: Path) -> None:
    (tmp_path / "requirements.txt").write_text(
        "openai[realtime] >= 1.0.0\n"
        "anthropic @ https://example.invalid/anthropic.whl\n"
        "langchain>=0.3.0\n"
        "torch>=2.0.0\n"
        "tensorflow>=2.0.0\n"
        "scikit_learn>=1.0.0\n"
        "ai>=1.0.0\n"
        "unknown-model-client>=1.0.0\n",
        encoding="utf-8",
    )
    (tmp_path / "pyproject.toml").write_text(
        "[tool.poetry.dependencies]\n"
        'python = "^3.11"\n'
        'google-genai = "^1.0"\n'
        'transformers = "^4.0"\n',
        encoding="utf-8",
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-ai-python-1",
        commit_sha="2" * 40,
    )

    categories = {item["name"]: item["category"] for item in profile["frameworks"]}
    assert categories["OpenAI SDK"] == "AI_PROVIDER_SDK"
    assert categories["Anthropic SDK"] == "AI_PROVIDER_SDK"
    assert categories["LangChain"] == "AI_ORCHESTRATION"
    assert categories["PyTorch"] == "ML_FRAMEWORK"
    assert categories["TensorFlow"] == "ML_FRAMEWORK"
    assert categories["scikit-learn"] == "ML_FRAMEWORK"
    assert categories["Google Gen AI SDK"] == "AI_PROVIDER_SDK"
    assert categories["Hugging Face Transformers"] == "ML_FRAMEWORK"
    assert all(item["name"] != "unknown-model-client" for item in profile["frameworks"])
    assert all(item["name"] != "Vercel AI SDK" for item in profile["frameworks"])

    facts_by_path: dict[str, list[dict[str, object]]] = {}
    for fact in profile["candidateFacts"]:
        facts_by_path.setdefault(fact["evidence"]["path"], []).append(fact)

    assert len(facts_by_path["requirements.txt"]) == 6
    assert len(facts_by_path["pyproject.toml"]) == 2
    for facts in facts_by_path.values():
        for fact in facts:
            assert "does not establish runtime AI use" in fact["statement"]
            assert fact["evidence"]["startLine"] == fact["evidence"]["endLine"]
            assert fact["evidence"]["excerptSha256"].startswith("sha256:")


def test_pyproject_pep621_arrays_do_not_classify_optional_group_names(
    tmp_path: Path,
) -> None:
    (tmp_path / "pyproject.toml").write_text(
        "[project]\n"
        'dependencies = ["openai>=1", "torch>=2"]\n'
        "\n"
        "[project.optional-dependencies]\n"
        "ai = [\n"
        '  "anthropic>=0.30",\n'
        "]\n",
        encoding="utf-8",
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-pep621-1",
        commit_sha="3" * 40,
    )

    frameworks = profile["frameworks"]
    assert {(item["name"], item["category"]) for item in frameworks} == {
        ("OpenAI SDK", "AI_PROVIDER_SDK"),
        ("PyTorch", "ML_FRAMEWORK"),
        ("Anthropic SDK", "AI_PROVIDER_SDK"),
    }
    assert all(item["name"] != "Vercel AI SDK" for item in frameworks)
    facts = profile["candidateFacts"]
    assert len(facts) == 3
    assert {fact["evidence"]["startLine"] for fact in facts} == {2, 6}


def test_package_json_framework_provenance_is_scoped_to_dependency_section(
    tmp_path: Path,
) -> None:
    (tmp_path / "package.json").write_text(
        "{\n"
        '  "keywords": ["openai"],\n'
        '  "dependencies": {\n'
        '    "openai": "^4.0.0"\n'
        "  },\n"
        '  "devDependencies": {\n'
        '    "openai": "^4.1.0"\n'
        "  }\n"
        "}\n",
        encoding="utf-8",
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-json-provenance-1",
        commit_sha="4" * 40,
    )

    observations = [item for item in profile["frameworks"] if item["name"] == "OpenAI SDK"]
    assert [item["line"] for item in observations] == [4, 7]
    facts = [fact for fact in profile["candidateFacts"] if "OpenAI SDK" in fact["statement"]]
    assert [fact["evidence"]["startLine"] for fact in facts] == [4, 7]


def test_monorepo_fixture_with_prefix_scoping(tmp_path: Path) -> None:
    (tmp_path / "pnpm-workspace.yaml").write_text("packages:\n  - 'apps/*'\n", encoding="utf-8")

    # apps/web
    web_dir = tmp_path / "apps/web"
    web_dir.mkdir(parents=True)
    (web_dir / "package.json").write_text(
        json.dumps({
            "name": "@lcsp/web",
            "version": "1.0.0",
            "dependencies": {
                "next": "^14.0.0",
                "react": "^18.2.0"
            }
        }, indent=2),
        encoding="utf-8"
    )

    # apps/api
    api_dir = tmp_path / "apps/api"
    api_dir.mkdir(parents=True)
    (api_dir / "package.json").write_text(
        json.dumps({
            "name": "@lcsp/api",
            "version": "1.0.0",
            "dependencies": {
                "@nestjs/core": "^10.0.0",
                "@prisma/client": "^5.0.0",
                "ioredis": "^5.3.0"
            }
        }, indent=2),
        encoding="utf-8"
    )

    # Dockerfile & CI
    (tmp_path / "Dockerfile").write_text("FROM node:20-alpine\nEXPOSE 3000\n", encoding="utf-8")
    ci_dir = tmp_path / ".github/workflows"
    ci_dir.mkdir(parents=True)
    (ci_dir / "ci.yml").write_text("name: CI\non: [push]\n", encoding="utf-8")

    # Unscoped scan: sees all packages
    full_profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-mono-1",
        commit_sha="a" * 40,
        source_path_prefix=None,
    )
    manifest_paths = [m["path"] for m in full_profile["manifests"]]
    assert "apps/web/package.json" in manifest_paths
    assert "apps/api/package.json" in manifest_paths
    build_sys_names = [b["name"] for b in full_profile["buildSystems"]]
    assert "pnpm workspace" in build_sys_names
    containers = [c["kind"] for c in full_profile["containerization"]]
    assert "DOCKERFILE" in containers

    # Scoped scan: strictly apps/api
    scoped_profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-mono-1",
        commit_sha="a" * 40,
        source_path_prefix="apps/api",
    )
    scoped_manifest_paths = [m["path"] for m in scoped_profile["manifests"]]
    assert "apps/api/package.json" in scoped_manifest_paths
    assert "apps/web/package.json" not in scoped_manifest_paths


def test_malicious_and_oversized_file_protection(tmp_path: Path) -> None:
    # Oversize manifest
    large_pkg = tmp_path / "package.json"
    large_pkg.write_text(" " * (100 * 1024), encoding="utf-8")

    # Scanner with 50KB limit
    scanner = RepositoryScanner(
        tmp_path,
        repository_id="repo-guard-1",
        commit_sha="b" * 40,
        max_manifest_size_bytes=50 * 1024,
    )
    profile = scanner.scan()

    gaps = profile["knownGaps"]
    assert any(g["reason"] == "FILE_SIZE_LIMIT_EXCEEDED" for g in gaps)


def test_profile_bounds_large_observation_collections_with_explicit_gaps(
    tmp_path: Path,
) -> None:
    package = json.dumps({"dependencies": {"openai": "^4.0.0"}})
    for index in range(501):
        package_dir = tmp_path / f"package-{index:03d}"
        package_dir.mkdir()
        (package_dir / "package.json").write_text(package, encoding="utf-8")

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-bounded-profile",
        commit_sha="d" * 40,
    )

    assert len(profile["manifests"]) == 500
    assert len(profile["frameworks"]) == 500
    assert len(profile["candidateFacts"]) == 500
    limit_details = {
        gap.get("detail", "")
        for gap in profile["knownGaps"]
        if gap["reason"] == "COLLECTION_LIMIT_REACHED"
    }
    assert any("collection manifests contained 501" in detail for detail in limit_details)
    assert any("collection frameworks contained 501" in detail for detail in limit_details)
    assert any("collection candidateFacts contained 501" in detail for detail in limit_details)
    assert validate_repository_profile_error(
        profile,
        repository_id="repo-bounded-profile",
        commit_sha="d" * 40,
        source_path_prefix=None,
    ) is None


def test_profile_bounds_manifest_dependencies_and_gap_ledger(tmp_path: Path) -> None:
    dependencies = {f"package-{index:04d}": "1.0.0" for index in range(5_001)}
    (tmp_path / "package.json").write_text(
        json.dumps({"dependencies": dependencies}),
        encoding="utf-8",
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-bounded-dependencies",
        commit_sha="e" * 40,
    )

    assert len(profile["manifests"][0]["dependencies"]) == 5_000
    assert any(
        gap["reason"] == "COLLECTION_LIMIT_REACHED"
        and gap["path"] == "package.json"
        and "dependencies contained 5001" in gap.get("detail", "")
        for gap in profile["knownGaps"]
    )

    scanner = RepositoryScanner(
        tmp_path / "empty",
        repository_id="repo-bounded-gaps",
        commit_sha="f" * 40,
    )
    scanner.workspace_path.mkdir()
    scanner.known_gaps = [
        {"path": f"file-{index}", "reason": "UNSUPPORTED_SYNTAX"}
        for index in range(1_001)
    ]
    gap_profile = scanner.scan()
    assert len(gap_profile["knownGaps"]) == 1_000
    assert gap_profile["knownGaps"][-1]["reason"] == "COLLECTION_LIMIT_REACHED"
    assert "omitted 2 additional gap records" in gap_profile["knownGaps"][-1]["detail"]


def test_secret_redaction_in_excerpts(tmp_path: Path) -> None:
    pkg = tmp_path / "package.json"
    pkg.write_text(
        json.dumps({
            "name": "secret-app",
            "dependencies": {
                "express": "^4.18.2"
            },
            "customConfig": {
                "apiKey": "sk-1234567890abcdef1234567890abcdef"
            }
        }, indent=2),
        encoding="utf-8"
    )

    profile = scan_repository_workspace(
        tmp_path,
        repository_id="repo-secret-1",
        commit_sha="c" * 40,
    )

    # Verify no raw API key appears in framework excerpts or facts
    for fw in profile["frameworks"]:
        assert "sk-1234567890" not in fw["evidenceExcerpt"]
    for fact in profile["candidateFacts"]:
        assert "sk-1234567890" not in fact["statement"]


class FakeSandboxBackend:
    def __init__(self, workspace_path: Path):
        self.workspace_path = workspace_path
        self.storage: dict[str, str] = {}

    def read(self, path: str):
        if path in self.storage:
            return self.storage[path]
        return SimpleNamespace(error="NOT_FOUND")

    def write(self, path: str, content: str):
        self.storage[path] = content
        return SimpleNamespace(error=None)


def test_ensure_repository_profile_cache_reuse_and_invalidation(tmp_path: Path) -> None:
    (tmp_path / "package.json").write_text(
        json.dumps({"name": "app", "dependencies": {"express": "^4.18.2"}}),
        encoding="utf-8"
    )
    backend = FakeSandboxBackend(tmp_path)

    # Initial scan: writes cache
    profile1 = ensure_repository_profile(
        backend,
        repository_id="repo-cache-1",
        commit_sha="d" * 40,
        source_path_prefix=None,
        workspace_path=tmp_path,
    )
    assert "/workspace/runtime/repository_profile.json" in backend.storage

    # Second call with same pins: reuses cache
    profile2 = ensure_repository_profile(
        backend,
        repository_id="repo-cache-1",
        commit_sha="d" * 40,
        source_path_prefix=None,
        workspace_path=tmp_path,
    )
    assert profile1["contentDigest"] == profile2["contentDigest"]

    # Call with changed commitSha: re-scans
    profile3 = ensure_repository_profile(
        backend,
        repository_id="repo-cache-1",
        commit_sha="e" * 40,
        source_path_prefix=None,
        workspace_path=tmp_path,
    )
    assert profile3["commitSha"] == "e" * 40


def test_missing_workspace_records_explicit_known_gap(tmp_path: Path) -> None:
    non_existent = tmp_path / "does-not-exist"
    scanner = RepositoryScanner(
        non_existent,
        repository_id="repo-missing-1",
        commit_sha="f" * 40,
    )
    profile = scanner.scan()
    assert profile["scannedFileCount"] == 0
    assert len(profile["knownGaps"]) >= 1
    gap = next((g for g in profile["knownGaps"] if g["reason"] == "WORKSPACE_NOT_FOUND"), None)
    assert gap is not None
    assert str(non_existent) in gap["detail"]

    # When workspace path is a file, not a directory
    file_path = tmp_path / "regular_file.txt"
    file_path.write_text("hello", encoding="utf-8")
    scanner_file = RepositoryScanner(
        file_path,
        repository_id="repo-file-1",
        commit_sha="f" * 40,
    )
    file_profile = scanner_file.scan()
    assert file_profile["scannedFileCount"] == 0
    assert any(g["reason"] == "WORKSPACE_NOT_DIRECTORY" for g in file_profile["knownGaps"])


def test_zero_file_scan_produces_valid_profile(tmp_path: Path) -> None:
    empty_workspace = tmp_path / "empty_repo"
    empty_workspace.mkdir(parents=True)
    profile = scan_repository_workspace(
        empty_workspace,
        repository_id="repo-zero-1",
        commit_sha="0" * 40,
    )
    assert profile["scannedFileCount"] == 0
    assert profile["languages"] == []
    assert profile["manifests"] == []
    assert profile["knownGaps"] == []
    assert profile["contentDigest"].startswith("sha256:")


def test_ensure_repository_profile_executes_in_sandbox_when_supported(tmp_path: Path) -> None:
    class SandboxExecutionBackend:
        def __init__(self):
            self.storage: dict[str, str] = {}
            self.commands: list[str] = []

        def read(self, path: str):
            if path in self.storage:
                return self.storage[path]
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, path: str, content: str):
            self.storage[path] = content
            return SimpleNamespace(error=None)

        def execute(self, cmd: str, timeout: int | None = None):
            self.commands.append(cmd)
            # Simulate running scanner inside sandbox returning a valid profile JSON
            mock_profile = {
                "repositoryId": "repo-sandbox-1",
                "commitSha": "1" * 40,
                "scannerVersion": SCANNER_VERSION,
                "sourcePathPrefix": None,
                "scannedFileCount": 3,
                "languages": [{"language": "Python", "fileCount": 3, "estimatedLines": 100}],
                "manifests": [],
                "frameworks": [],
                "buildSystems": [],
                "ciWorkflows": [],
                "containerization": [],
                "candidateFacts": [],
                "knownGaps": [],
            }
            mock_profile["contentDigest"] = compute_profile_digest(mock_profile)
            return SimpleNamespace(exit_code=0, output=json.dumps(mock_profile))

    backend = SandboxExecutionBackend()
    profile = ensure_repository_profile(
        backend,
        repository_id="repo-sandbox-1",
        commit_sha="1" * 40,
        source_path_prefix=None,
        workspace_path="/workspace/repository",
    )

    assert len(backend.commands) == 1
    assert "python3 -I" in backend.commands[0]
    assert "/tmp/.lcsp_scanner_" in backend.commands[0]
    assert profile["scannedFileCount"] == 3
    assert profile["contentDigest"].startswith("sha256:")
    assert "/workspace/runtime/repository_profile.json" in backend.storage

    # Second call with same pins reuses cache without calling execute again
    profile2 = ensure_repository_profile(
        backend,
        repository_id="repo-sandbox-1",
        commit_sha="1" * 40,
        source_path_prefix=None,
        workspace_path="/workspace/repository",
    )
    assert len(backend.commands) == 1
    assert profile2["contentDigest"] == profile["contentDigest"]


def test_ensure_repository_profile_fails_closed_without_host_fallback() -> None:
    class FailingSandboxBackend:
        def __init__(self):
            self.executed = False

        def read(self, _path: str):
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, _path: str, _content: str):
            return SimpleNamespace(error=None)

        def execute(self, _cmd: str, timeout: int | None = None):
            self.executed = True
            return SimpleNamespace(exit_code=1, output="sandbox crashed", stderr="segmentation fault")

    backend = FailingSandboxBackend()
    with pytest.raises(RuntimeError) as exc_info:
        ensure_repository_profile(
            backend,
            repository_id="repo-fail-1",
            commit_sha="2" * 40,
            source_path_prefix=None,
            workspace_path="/workspace/repository",
        )
    assert backend.executed is True
    assert "Docker sandbox repository pre-scan failed with exit code 1" in str(exc_info.value)


def test_ensure_repository_profile_rejects_corrupted_digest() -> None:
    class CorruptedDigestBackend:
        def __init__(self):
            self.commands: list[str] = []

        def read(self, _path: str):
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, _path: str, _content: str):
            return SimpleNamespace(error=None)

        def execute(self, cmd: str, timeout: int | None = None):
            self.commands.append(cmd)
            mock_profile = {
                "repositoryId": "repo-corrupt-1",
                "commitSha": "3" * 40,
                "scannerVersion": SCANNER_VERSION,
                "sourcePathPrefix": None,
                "scannedFileCount": 1,
                "languages": [],
                "manifests": [],
                "frameworks": [],
                "buildSystems": [],
                "ciWorkflows": [],
                "containerization": [],
                "candidateFacts": [],
                "knownGaps": [],
                "contentDigest": "sha256:" + "f" * 64,  # Intentionally fraudulent digest
            }
            return SimpleNamespace(exit_code=0, output=json.dumps(mock_profile))

    backend = CorruptedDigestBackend()
    with pytest.raises(RuntimeError) as exc_info:
        ensure_repository_profile(
            backend,
            repository_id="repo-corrupt-1",
            commit_sha="3" * 40,
            source_path_prefix=None,
            workspace_path="/workspace/repository",
        )
    assert "contentDigest mismatch" in str(exc_info.value)


def test_ensure_repository_profile_invalidates_corrupted_cache(tmp_path: Path) -> None:
    (tmp_path / "index.js").write_text("console.log('hello');\n", encoding="utf-8")
    backend = FakeSandboxBackend(tmp_path)
    # Put corrupted cache marker
    corrupted_cached = {
        "repositoryId": "repo-cache-inv",
        "commitSha": "4" * 40,
        "scannerVersion": SCANNER_VERSION,
        "sourcePathPrefix": None,
        "scannedFileCount": 1,
        "languages": [],
        "manifests": [],
        "frameworks": [],
        "buildSystems": [],
        "ciWorkflows": [],
        "containerization": [],
        "candidateFacts": [],
        "knownGaps": [],
        "contentDigest": "sha256:corrupted",
    }
    backend.write(
        "/workspace/runtime/repository_profile.json",
        json.dumps(corrupted_cached),
    )

    # Calling ensure_repository_profile should detect invalid cached digest, ignore cache, and re-scan
    profile = ensure_repository_profile(
        backend,
        repository_id="repo-cache-inv",
        commit_sha="4" * 40,
        source_path_prefix=None,
        workspace_path=tmp_path,
    )
    assert profile["contentDigest"] != "sha256:corrupted"
    assert profile["contentDigest"].startswith("sha256:")
    assert profile["scannedFileCount"] == 1


def test_ensure_repository_profile_fails_closed_on_write_staging_failure() -> None:
    class FailingWriteBackend:
        def __init__(self):
            self.execute_called = False

        def read(self, _path: str):
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, _path: str, _content: str):
            return SimpleNamespace(error="Permission denied writing /tmp staged file")

        def execute(self, _cmd: str, timeout: int | None = None):
            self.execute_called = True
            return SimpleNamespace(exit_code=0, output="{}")

    backend = FailingWriteBackend()
    with pytest.raises(RuntimeError) as exc_info:
        ensure_repository_profile(
            backend,
            repository_id="repo-write-fail-1",
            commit_sha="5" * 40,
            source_path_prefix=None,
            workspace_path="/workspace/repository",
        )
    assert "Failed to stage pre-scan tool into sandbox" in str(exc_info.value)
    assert "Permission denied writing /tmp staged file" in str(exc_info.value)
    assert backend.execute_called is False, "Execution must not be attempted if staging write failed"


def test_ensure_repository_profile_binds_execution_to_versioned_digest_and_prevents_stale_script() -> None:
    executed_commands = []
    written_paths = []

    class CapturingBackend:
        def read(self, _path: str):
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, path: str, _content: str):
            written_paths.append(path)
            return SimpleNamespace(error=None)

        def execute(self, cmd: str, timeout: int | None = None):
            executed_commands.append(cmd)
            mock_profile = {
                "repositoryId": "repo-digest-bind-1",
                "commitSha": "6" * 40,
                "scannerVersion": SCANNER_VERSION,
                "sourcePathPrefix": None,
                "scannedFileCount": 0,
                "languages": [],
                "manifests": [],
                "frameworks": [],
                "buildSystems": [],
                "ciWorkflows": [],
                "containerization": [],
                "candidateFacts": [],
                "knownGaps": [],
            }
            mock_profile["contentDigest"] = compute_profile_digest(mock_profile)
            return SimpleNamespace(exit_code=0, output=json.dumps(mock_profile))

    backend = CapturingBackend()
    profile = ensure_repository_profile(
        backend,
        repository_id="repo-digest-bind-1",
        commit_sha="6" * 40,
        source_path_prefix=None,
        workspace_path="/workspace/repository",
    )
    assert profile["repositoryId"] == "repo-digest-bind-1"
    assert len(written_paths) >= 1
    staged_path = written_paths[0]
    assert staged_path.startswith("/tmp/.lcsp_scanner_")
    assert staged_path.endswith(".py")
    assert any(staged_path in cmd for cmd in executed_commands)
    # Ensure execution called isolated python with the exact staged path
    assert any(f"python3 -I {staged_path}" in cmd for cmd in executed_commands)


def test_ensure_repository_profile_fails_on_invalid_profile_schema() -> None:
    class MalformedSchemaBackend:
        def read(self, _path: str):
            return SimpleNamespace(error="NOT_FOUND")

        def write(self, _path: str, _content: str):
            return SimpleNamespace(error=None)

        def execute(self, _cmd: str, timeout: int | None = None):
            # Missing required fields like languages, manifests, frameworks
            bad_profile = {
                "repositoryId": "repo-bad-schema-1",
                "commitSha": "7" * 40,
                "scannerVersion": SCANNER_VERSION,
            }
            return SimpleNamespace(exit_code=0, output=json.dumps(bad_profile))

    backend = MalformedSchemaBackend()
    with pytest.raises(RuntimeError) as exc_info:
        ensure_repository_profile(
            backend,
            repository_id="repo-bad-schema-1",
            commit_sha="7" * 40,
            source_path_prefix=None,
            workspace_path="/workspace/repository",
        )
    assert "Docker sandbox repository pre-scan produced invalid profile" in str(exc_info.value)


def test_source_ai_signals_detect_missing_manifest_imports_rest_endpoints_and_xai_sdk(tmp_path):
    (tmp_path / "ScriptToImages").mkdir()
    (tmp_path / "ScriptToImages" / "requirements.txt").write_text("xai-sdk\n", encoding="utf-8")

    (tmp_path / "Chatbot").mkdir()
    (tmp_path / "Chatbot" / "app.py").write_text(
        "from langchain_openai import ChatOpenAI\n", encoding="utf-8"
    )

    (tmp_path / "TheConstruct" / "src" / "utils").mkdir(parents=True)
    (tmp_path / "TheConstruct" / "src" / "utils" / "aiService.js").write_text(
        'const url = "https://api.openai.com/v1/chat/completions";\n', encoding="utf-8"
    )

    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "detector.onnx").write_bytes(b"fake-onnx")

    (tmp_path / ".env.example").write_text("OPENAI_API_KEY=\n", encoding="utf-8")

    profile = scan_repository_workspace(tmp_path, "repo-ai-signals", "a" * 40)
    fact_paths = {f["evidence"]["path"] for f in profile["candidateFacts"]}

    assert "ScriptToImages/requirements.txt" in fact_paths
    assert "Chatbot/app.py" in fact_paths
    assert "TheConstruct/src/utils/aiService.js" in fact_paths
    assert "models/detector.onnx" in fact_paths
    assert ".env.example" in fact_paths


def test_non_code_assets_do_not_consume_scanned_file_budget(tmp_path):
    (tmp_path / "assets").mkdir()
    for i in range(5):
        (tmp_path / "assets" / f"icon_{i}.png").write_bytes(b"png")
        (tmp_path / "assets" / f"style_{i}.css").write_text("body {}", encoding="utf-8")
    (tmp_path / "api").mkdir()
    (tmp_path / "api" / "llm.py").write_text("import openai\n", encoding="utf-8")

    profile = scan_repository_workspace(
        tmp_path, "repo-budget-filter", "b" * 40, max_scanned_files=2
    )
    fact_paths = {f["evidence"]["path"] for f in profile["candidateFacts"]}
    assert "api/llm.py" in fact_paths
    assert profile["scannedFileCount"] == 1
    assert not any(g["reason"] == "FILE_COUNT_LIMIT_REACHED" for g in profile["knownGaps"])


def test_prompt_files_i18n_exclusion_and_build_ai_inventory(tmp_path):
    from tools.common.capabilities.platform.repository_scanner import build_ai_inventory

    (tmp_path / "web" / "i18n" / "en").mkdir(parents=True)
    (tmp_path / "web" / "i18n" / "en" / "common.json").write_text('{"hi": "hello"}', encoding="utf-8")

    (tmp_path / "prompts").mkdir()
    (tmp_path / "prompts" / "system.md").write_text("You are an AI support agent.\n", encoding="utf-8")

    (tmp_path / "api").mkdir()
    (tmp_path / "api" / "chat.py").write_text(
        'import openai\nURL = "https://api.openai.com/v1/chat/completions"\n', encoding="utf-8"
    )
    (tmp_path / "requirements.txt").write_text("openai\n", encoding="utf-8")

    profile = scan_repository_workspace(tmp_path, "repo-layer2-3", "c" * 40)
    inventory = build_ai_inventory(profile)

    tier1_paths = [item["path"] for item in inventory["tier1CoreAiFiles"]]
    tier2_paths = [item["path"] for item in inventory["tier2ConfigAndWeights"]]

    assert "api/chat.py" in tier1_paths
    assert "prompts/system.md" in tier1_paths
    assert "requirements.txt" in tier2_paths
    # i18n directory must be excluded from scannedFileCount
    assert profile["scannedFileCount"] == 3


def test_pyproject_extras_brackets_do_not_truncate_ai_dependencies(tmp_path):
    from tools.common.capabilities.platform.repository_scanner import build_ai_inventory

    (tmp_path / "api").mkdir()
    (tmp_path / "api" / "pyproject.toml").write_text(
        '[project]\n'
        'name = "demo-llm"\n'
        'dependencies = [\n'
        '    "pydantic[email]>=2.0",\n'
        '    "google-cloud-aiplatform>=2.0.0",\n'
        '    "azure-ai-inference>=1.0.0",\n'
        '    "langfuse>=2.0.0",\n'
        '    "langsmith>=0.1.0",\n'
        '    "tiktoken>=0.7.0",\n'
        '    "qdrant-client>=1.9.0",\n'
        ']\n',
        encoding="utf-8",
    )
    profile = scan_repository_workspace(tmp_path, "repo-pyproject-extras", "d" * 40)
    inv = build_ai_inventory(profile)
    tier2_paths = [x["path"] for x in inv["tier2ConfigAndWeights"]]
    assert "api/pyproject.toml" in tier2_paths
    sig_names = {s["name"] for x in inv["tier2ConfigAndWeights"] for s in x["signals"]}
    assert "Google Vertex AI SDK" in sig_names
    assert "Azure AI Inference SDK" in sig_names
    assert "Langfuse LLM Observability" in sig_names
    assert "LangSmith LLM Observability" in sig_names
    assert "Tiktoken Tokenizer" in sig_names
    assert "Qdrant Vector Store" in sig_names


def test_one_hop_local_ai_caller_propagation_and_non_production_separation(tmp_path):
    from tools.common.capabilities.platform.repository_scanner import build_ai_inventory

    (tmp_path / "core").mkdir()
    (tmp_path / "core" / "inference_manager.py").write_text("import onnxruntime\n", encoding="utf-8")
    (tmp_path / "core" / "face_analyser.py").write_text("from core import inference_manager\n", encoding="utf-8")
    (tmp_path / "experiments").mkdir()
    (tmp_path / "experiments" / "benchmark.py").write_text(
        "import torch\nimport tensorflow\nimport onnxruntime\n", encoding="utf-8"
    )

    profile = scan_repository_workspace(tmp_path, "repo-1hop", "e" * 40)
    inv = build_ai_inventory(profile)
    t1_paths = [x["path"] for x in inv["tier1CoreAiFiles"]]
    non_prod_paths = [x["path"] for x in inv["nonProductionAiFiles"]]

    assert "core/inference_manager.py" in t1_paths
    assert "core/face_analyser.py" in t1_paths
    # Benchmark experiment must be separated out of Tier-1 production files.
    assert "experiments/benchmark.py" not in t1_paths
    assert "experiments/benchmark.py" in non_prod_paths


def test_format_ai_inventory_compact_fits_many_more_files_within_budget():
    from tools.common.capabilities.platform.repository_scanner import format_ai_inventory_compact

    inventory = {
        "repositoryId": "T38",
        "commitSha": "a" * 40,
        "scannerVersion": "LCSP_PRE_SCAN_V1",
        "scannedFileCount": 317,
        "tier1CoreAiFiles": [
            {
                "path": f"deepface/modules/mod_{i}.py",
                "signalCount": 2,
                "categories": ["ML_FRAMEWORK"],
                "signals": [
                    {"name": "DeepFace Import", "category": "ML_FRAMEWORK", "line": 10},
                    {"name": "TensorFlow/Keras Import", "category": "ML_FRAMEWORK", "line": 12},
                ],
            }
            for i in range(30)
        ],
        "tier2ConfigAndWeights": [],
    }
    compact = format_ai_inventory_compact(inventory, max_chars=1500)
    assert len(compact) <= 1500
    bullet_lines = [ln for ln in compact.splitlines() if ln.startswith("- ")]
    # Raw JSON fits only ~4-5 files in 1500 chars; compact format must fit >= 20 files.
    assert len(bullet_lines) >= 20
    assert "commitSha" not in compact
    assert "scannerVersion" not in compact


def test_architectural_ai_signals_detect_onnx_providers_weight_urls_and_llm_abstractions(tmp_path):
    from tools.common.capabilities.platform.repository_scanner import build_ai_inventory

    (tmp_path / "modules").mkdir()
    (tmp_path / "modules" / "gpu_processing.py").write_text(
        'PROVIDERS = ["CUDAExecutionProvider", "CoreMLExecutionProvider"]\n', encoding="utf-8"
    )
    (tmp_path / "modules" / "model_downloader.py").write_text(
        'URL = "https://huggingface.co/org/repo/resolve/main/model.onnx"\n', encoding="utf-8"
    )
    (tmp_path / "core").mkdir()
    (tmp_path / "core" / "agent_runner.py").write_text(
        "executor = AgentExecutor(agent=agent, tools=tools)\n", encoding="utf-8"
    )
    # Plain CRUD file must stay completely clean (zero false positives).
    (tmp_path / "core" / "user_crud.py").write_text(
        "class UserModel:\n    def prompt_user(self): return 'ok'\n", encoding="utf-8"
    )
    # Shared constant/choice file must NOT propagate 1-hop to pure UI callers.
    (tmp_path / "core" / "choices.py").write_text(
        'EXECUTION_PROVIDERS = ["CUDAExecutionProvider"]\n', encoding="utf-8"
    )
    (tmp_path / "ui").mkdir()
    (tmp_path / "ui" / "dropdown.py").write_text(
        "from core import choices\n", encoding="utf-8"
    )

    profile = scan_repository_workspace(tmp_path, "repo-arch-signals", "f" * 40)
    inv = build_ai_inventory(profile)
    t1_paths = {x["path"] for x in inv["tier1CoreAiFiles"]}
    assert "modules/gpu_processing.py" in t1_paths
    assert "modules/model_downloader.py" in t1_paths
    assert "core/agent_runner.py" in t1_paths
    assert "core/user_crud.py" not in t1_paths
    assert "ui/dropdown.py" not in t1_paths


def test_detects_tfjs_models_excludes_interface_1hop_and_github_scripts(tmp_path):
    from tools.common.capabilities.platform.repository_scanner import build_ai_inventory

    # 1. Browser TensorFlow.js model import (@tensorflow-models/coco-ssd)
    (tmp_path / "frontend" / "src").mkdir(parents=True)
    (tmp_path / "frontend" / "src" / "WebCam.jsx").write_text(
        "import * as cocossd from '@tensorflow-models/coco-ssd';\nexport default function WebCam() {}\n",
        encoding="utf-8",
    )

    # 2. Shared Interface.ts type file must NOT anchor 1-hop caller propagation to credential schemas
    (tmp_path / "packages" / "components" / "src").mkdir(parents=True)
    (tmp_path / "packages" / "components" / "src" / "Interface.ts").write_text(
        "export interface INode { template?: PromptTemplate; }\n",
        encoding="utf-8",
    )
    (tmp_path / "packages" / "components" / "credentials").mkdir(parents=True)
    (tmp_path / "packages" / "components" / "credentials" / "AirtableApi.credential.ts").write_text(
        "import { INode } from '../src/Interface';\nexport class AirtableApi {}\n",
        encoding="utf-8",
    )

    # 3. CI helper scripts under .github/scripts/ must be separated into nonProductionAiFiles
    (tmp_path / ".github" / "scripts").mkdir(parents=True)
    (tmp_path / ".github" / "scripts" / "fuzz.py").write_text(
        "import torch\n",
        encoding="utf-8",
    )

    profile = scan_repository_workspace(tmp_path, "repo-batch2-fixes", "1" * 40)
    inv = build_ai_inventory(profile)
    t1_paths = {x["path"] for x in inv["tier1CoreAiFiles"]}
    np_paths = {x["path"] for x in inv["nonProductionAiFiles"]}

    assert "frontend/src/WebCam.jsx" in t1_paths
    assert "packages/components/credentials/AirtableApi.credential.ts" not in t1_paths
    assert ".github/scripts/fuzz.py" not in t1_paths
    assert ".github/scripts/fuzz.py" in np_paths






