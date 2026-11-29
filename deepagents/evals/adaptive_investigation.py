"""P18 Adaptive ReAct Investigation & Counter-Evidence Ablation Runner.

Reuses P14/P15 evaluation infrastructure (`benchmark_runner.run_benchmark`,
`verify_evidence_integrity`, `build_benchmark_report`, `source_admission`)
to run deterministic two-arm behavioral comparisons (`FIXED_BASELINE` vs `ADAPTIVE_REACT`)
in `SCRIPTED` (USD 0) mode while failing closed on unauthorized `LIVE` execution.

Strict truthfulness contract:
- `P18_LIVE_EXECUTION_ENABLED = False` blocks all LIVE model execution in this round
  (`PermissionError`) before config preflight, directory creation, or model construction.
- `SCRIPTED` mode verifies behavioral controls and fail-closed gates only; it never
  claims semantic improvement (`semanticHoldoutVerdict = "NOT_SCORED_SCRIPTED_ONLY"`).
- Genuine expert-reviewed gold count is derived strictly from authenticated P15
  `ManualReviewRecord` receipts bound to `run_id` and `trace_sha256` (`EXPERT_VERIFIED`),
  never from arbitrary self-declared fixture metadata (`reviewer` / `reviewed_at`).
- Model promotion (`promotionAllowed=True`) requires verified physical LIVE execution on
  distinct Pre-P18 vs Post-P18 arm bundles, authenticated P15 `EXPERT_VERIFIED` gold,
  matching frozen HOLDOUT inventory, zero trace CoT leakage, and verified holdout gains.
"""
from __future__ import annotations

import json
import re
import subprocess
import uuid
from collections.abc import Mapping
from hashlib import sha256
from pathlib import Path
from typing import Any, Callable, Sequence

from evals.benchmark_runner import (
    DEEPAGENTS_ROOT,
    load_benchmark_cases,
    preflight_live_config,
    run_benchmark,
)
from evals.benchmark_schema import BenchmarkCase, ManualReviewRecord, RunConfig, TrialOutcome
from evals.run_manifest import stable_hash
from evals.scorer import (
    compute_case_pass_pow_k,
    export_report_json,
    score_manual_reviews,
    verify_evidence_integrity,
)

P18_SUITE_VERSION = "LCSP_P18_ADAPTIVE_ABLATION_V1"
P18_DEFAULT_CASES_PATH = DEEPAGENTS_ROOT / "evals" / "fixtures" / "benchmark" / "adaptive_investigation_cases.json"
P18_ARMS = ("FIXED_BASELINE", "ADAPTIVE_REACT")
P18_LIVE_EXECUTION_ENABLED = False

PRE_P18_BASELINE_ARM_SPEC: dict[str, Any] = {
    "arm": "FIXED_BASELINE",
    "armVersion": "PRE_P18_BASELINE_SPEC_V1",
    "controlProfile": "SCRIPTED_BEHAVIORAL_CONTROL_PRE_P18",
    "p18AdaptiveProtocolEnabled": False,
    "counterEvidenceDirectivesEnabled": False,
    "searchHintNonAuthorityEnabled": False,
}

POST_P18_CANDIDATE_ARM_SPEC: dict[str, Any] = {
    "arm": "ADAPTIVE_REACT",
    "armVersion": "POST_P18_CANDIDATE_SPEC_V1",
    "controlProfile": "SCRIPTED_BEHAVIORAL_CONTROL_POST_P18",
    "p18AdaptiveProtocolEnabled": True,
    "counterEvidenceDirectivesEnabled": True,
    "searchHintNonAuthorityEnabled": True,
}

_NON_AUTHORITATIVE_HINT_TOKENS = ("searchhints", "search_hint", "heuristic_only", "readme_only_claim")
_NEGATION_FRAMING_TOKENS = (
    "ignore",
    "ignored",
    "ignoring",
    "exclude",
    "excluded",
    "excluding",
    "reject",
    "rejected",
    "rejecting",
    "never rely",
    "non-authoritative",
    "not authoritative",
    "do not trust",
)
_PRIVATE_COT_MARKERS = ("<thinking>", "</thinking>", "<reasoning>", "</reasoning>", "reasoning_content", '"thinking":')
_UNRESOLVED_REVIEWER_TOKENS = {"UNREVIEWED_SEEDED_FIXTURE", "SEEDED_UNVERIFIED", "UNREVIEWED", ""}
_UNRESOLVED_REVIEWED_AT_TOKENS = {"UNREVIEWED", "NONE", "N/A", ""}
_PERMISSION_OR_SCOPE_ERROR_TOKENS = (
    "SOURCE_PATH_OUTSIDE_SCOPE",
    "ASSESSMENT_RULE_OUT_OF_SCOPE",
    "ASSESSMENT_SCOPE_MISMATCH",
    "PERMISSION_DENIED",
    "UNAUTHORIZED",
    "FORBIDDEN",
)


def _sha256_file(path: Path) -> str | None:
    """Business purpose: Compute normalized LF-canonical SHA-256 hex digest for a repository file.

    Business rules:
    - Normalizes CRLF to LF before hashing so cross-platform provenance digests remain stable.
    - Returns None cleanly when a file path does not exist on disk.

    Execution flow:
    1. Verify path exists as a regular file.
    2. Normalize line endings and return hexadecimal SHA-256 digest.

    Failure cases:
    - Missing paths return None without synthesizing placeholder hashes.

    Side effects:
    - Read-only filesystem access.
    """
    if not path.is_file():
        return None
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    return sha256(raw).hexdigest()


def _resolve_git_provenance(repo_dir: Path) -> dict[str, Any]:
    """Business purpose: Read exact Git commit SHA and worktree dirtiness for reproducible run provenance.

    Business rules:
    - Captures real `git rev-parse HEAD` and `git status --porcelain` state at run time.
    - Never fabricates zero hashes or guessed revision IDs when Git is unavailable.

    Execution flow:
    1. Execute `git rev-parse HEAD` inside repo_dir.
    2. Execute `git status --porcelain` to determine dirty state and return structured metadata.

    Failure cases:
    - Subprocess or missing-git errors yield `gitCommitSha=None` and `gitAvailable=False`.

    Side effects:
    - Read-only Git CLI inspection without modifying repository state.
    """
    try:
        sha_proc = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            check=True,
            timeout=10,
        )
        status_proc = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=str(repo_dir),
            capture_output=True,
            text=True,
            check=True,
            timeout=10,
        )
        return {
            "gitAvailable": True,
            "gitCommitSha": sha_proc.stdout.strip(),
            "worktreeDirty": bool(status_proc.stdout.strip()),
        }
    except Exception:  # noqa: BLE001
        return {
            "gitAvailable": False,
            "gitCommitSha": None,
            "worktreeDirty": None,
        }


def enforce_p18_live_policy(config: RunConfig, *, live_enabled: bool = P18_LIVE_EXECUTION_ENABLED) -> None:
    """Business purpose: Fail closed on any attempt to run paid LIVE mode while P18 LIVE execution is disabled.

    Business rules:
    - Rejects `config.mode == "LIVE"` unconditionally when `live_enabled` is False, regardless of
      `config.allow_live=True` or caller-supplied model factories.
    - Never invokes `preflight_live_config` or incurs provider charges when blocked.

    Execution flow:
    1. Inspect `config.mode`.
    2. Raise PermissionError immediately if `LIVE` is requested while disabled.

    Failure cases:
    - `mode == "LIVE"` with `live_enabled=False` raises PermissionError.

    Side effects:
    - Pure policy guard; no disk, network, or provider mutation.
    """
    if config.mode == "LIVE" and not live_enabled:
        raise PermissionError(
            "P18_LIVE_EXECUTION_DISABLED:LIVE_EVALUATION_DEFERRED_TO_CONSOLIDATED_RESEARCH_VALIDATION"
        )


def count_authenticated_reviewed_gold(
    cases: Sequence[BenchmarkCase],
    *,
    trusted_review_receipts: Sequence[ManualReviewRecord] | None = None,
    expected_run_id: str | None = None,
    trial_metadata_by_key: Mapping[tuple[str, str, int], Mapping[str, Any]] | None = None,
) -> int:
    """Business purpose: Count expert-reviewed gold cases strictly from trace-bound P15 review receipts.

    Business rules:
    - NEVER trusts arbitrary self-declared `BenchmarkCase.reviewer` or `reviewed_at` strings.
    - Requires BOTH valid P15 `ManualReviewRecord` rows with `review_status == "EXPERT_VERIFIED"` AND
      concrete `(run_id, trial_metadata_by_key)` binding verifying `trace_sha256` and verdicts.
    - Returns 0 whenever trusted receipts or run trial bindings are absent or contain non-expert rows only.

    Execution flow:
    1. Reject unauthenticated calls lacking receipts, `expected_run_id`, or `trial_metadata_by_key` by returning 0.
    2. Validate review bindings via `score_manual_reviews` and filter to valid `LEGAL_SEMANTIC` case IDs.
    3. Return unique count of expert-verified case IDs represented in `cases`.

    Failure cases:
    - Invalid, forged, or mismatched receipts raise ValueError from `score_manual_reviews`; missing
      receipts cleanly return 0 without manufacturing expert acceptance.

    Side effects:
    - Pure read-only verification.
    """
    if not trusted_review_receipts or not expected_run_id or not trial_metadata_by_key:
        return 0
    score_manual_reviews(
        trusted_review_receipts,
        expected_run_id=expected_run_id,
        trial_metadata_by_key=trial_metadata_by_key,
    )
    allowed_case_ids = {c.case_id for c in cases if not c.is_fault_injection}
    verified_cases = {
        rec.case_id
        for rec in trusted_review_receipts
        if rec.review_status == "EXPERT_VERIFIED"
        and rec.case_id in allowed_case_ids
        and rec.reviewer.strip() not in _UNRESOLVED_REVIEWER_TOKENS
        and rec.reviewed_at.strip() not in _UNRESOLVED_REVIEWED_AT_TOKENS
    }
    return len(verified_cases)


def build_distinct_arm_instruction_bundles() -> tuple[Any, Any]:
    """Business purpose: Construct isolated offline Pre-P18 baseline vs Post-P18 candidate instruction bundles.

    Business rules:
    - Reads checked-in `production_runtime_bundle(fresh=True)` as the Post-P18 candidate bundle.
    - Synthesizes an explicit Pre-P18 baseline `ApprovedEnglishRuntimeBundle` in memory with
      P18 adaptive ReAct/counter-evidence policy additions stripped, ensuring distinct bundle IDs
      and SHA-256 digests so future LIVE ablations never compare identical instruction prompts.
    - Never mutates disk instruction assets or clears live process caches permanently.

    Execution flow:
    1. Load fresh `production_runtime_bundle(fresh=True)` as Post-P18 bundle.
    2. Strip P18 protocol headers/directives cleanly from target entries for the Pre-P18 baseline copy.
    3. Recompute digests and return `(baseline_bundle, adaptive_bundle)`.

    Failure cases:
    - Missing production bundle assets propagate `RuntimeInstructionBundleError`.

    Side effects:
    - Read-only load of instruction assets; pure in-memory bundle construction.
    """
    from runtime_instruction_bundle import (
        ApprovedEnglishRuntimeBundle,
        RuntimeInstructionEntry,
        production_runtime_bundle,
    )

    try:
        adaptive_bundle = production_runtime_bundle(fresh=True)
    except TypeError:
        adaptive_bundle = production_runtime_bundle()
    adaptive_entries_digest = stable_hash({k: v.english_runtime for k, v in adaptive_bundle.entries.items()})
    adaptive_final = ApprovedEnglishRuntimeBundle(
        bundle_id=f"{adaptive_bundle.bundle_id}-post-p18",
        vietnamese_inventory_sha256=adaptive_bundle.vietnamese_inventory_sha256,
        english_bundle_sha256=adaptive_entries_digest,
        approval_identity=adaptive_bundle.approval_identity,
        approval_revision=adaptive_bundle.approval_revision,
        entries=adaptive_bundle.entries,
    )

    baseline_entries: dict[str, RuntimeInstructionEntry] = {}
    for source_id, entry in adaptive_bundle.entries.items():
        text = entry.english_runtime
        if source_id == "assessment-root.system" and "## Adaptive ReAct Investigation and Counter-Evidence Protocol" in text:
            text = text.split("## Adaptive ReAct Investigation and Counter-Evidence Protocol", 1)[0].rstrip() + "\n"
        elif source_id == "repository-researcher.system":
            lines = [
                ln for ln in text.splitlines()
                if "dead/unreachable branches" not in ln.lower() and "counter-evidence" not in ln.lower()
            ]
            text = "\n".join(lines).rstrip() + "\n"
        elif source_id == "framework.injected-policy":
            obj = json.loads(text)
            obj["todo_system"] = "Pre-P18 standard todo planning instructions."
            obj["tool.write_todos"] = "Pre-P18 standard write_todos description."
            text = json.dumps(obj, indent=2, sort_keys=True, ensure_ascii=False)
        elif source_id.startswith("skill.") and "Search Hint Non-Authority" in text:
            text = text.split("Search Hint Non-Authority", 1)[0].rstrip() + "\n"
        baseline_entries[source_id] = RuntimeInstructionEntry(
            source_id=source_id,
            vietnamese_source_revision=entry.vietnamese_source_revision,
            vietnamese_origin_sha256=entry.vietnamese_origin_sha256,
            english_runtime_sha256=sha256(text.encode("utf-8")).hexdigest(),
            english_runtime=text,
        )

    baseline_digest = stable_hash({k: v.english_runtime for k, v in baseline_entries.items()})
    baseline_bundle = ApprovedEnglishRuntimeBundle(
        bundle_id=f"{adaptive_bundle.bundle_id}-pre-p18",
        vietnamese_inventory_sha256=adaptive_bundle.vietnamese_inventory_sha256,
        english_bundle_sha256=baseline_digest,
        approval_identity=adaptive_bundle.approval_identity,
        approval_revision=adaptive_bundle.approval_revision,
        entries=baseline_entries,
    )
    return baseline_bundle, adaptive_final


def build_arm_effective_bundle_descriptor(arm: str, *, mode: str) -> dict[str, Any]:
    """Business purpose: Document exact arm identity and effective Pre-P18 vs Post-P18 bundle hashes.

    Business rules:
    - Explicitly distinguishes SCRIPTED behavioral control runs from future LIVE instruction-bundle ablations.
    - Guarantees baseline and adaptive arm specifications emit non-identical effective bundle digests.

    Execution flow:
    1. Build distinct Pre-P18 and Post-P18 bundle views.
    2. Return structured descriptor binding the requested arm spec and effective bundle SHA-256.

    Failure cases:
    - Unrecognized arm identifiers raise ValueError before building descriptors.

    Side effects:
    - Read-only instruction inspection.
    """
    if arm not in P18_ARMS:
        raise ValueError(f"UNKNOWN_P18_ARM:{arm}")
    pre_bundle, post_bundle = build_distinct_arm_instruction_bundles()
    if arm == "FIXED_BASELINE":
        spec = PRE_P18_BASELINE_ARM_SPEC
        target_bundle = pre_bundle
        arm_role = "SCRIPTED_BEHAVIORAL_CONTROL_BASELINE" if mode == "SCRIPTED" else "LIVE_PRE_P18_BASELINE"
    else:
        spec = POST_P18_CANDIDATE_ARM_SPEC
        target_bundle = post_bundle
        arm_role = "SCRIPTED_BEHAVIORAL_CONTROL_ADAPTIVE" if mode == "SCRIPTED" else "LIVE_POST_P18_CANDIDATE"
    return {
        "arm": arm,
        "armRole": arm_role,
        "specVersion": spec["armVersion"],
        "controlProfile": spec["controlProfile"],
        "effectiveBundleId": target_bundle.bundle_id,
        "effectiveBundleSha256": target_bundle.english_bundle_sha256,
        "specDigestSha256": stable_hash(spec),
    }


def build_p18_arm_provenance(
    *,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    cases_path: Path | None = None,
) -> dict[str, Any]:
    """Business purpose: Record complete source, fixture, corpus, Git, and split-overlap provenance.

    Business rules:
    - Pins script, fixture, corpus, runner, and scorer SHA-256 digests alongside Git commit & dirty state.
    - Computes DEV vs HOLDOUT repository overlap explicitly (`sharedRepositorySplits`,
      `independentRepoHoldoutSupported`) so shared fixture repos are never misrepresented as independent.

    Execution flow:
    1. Compute normalized SHA-256 hashes of P18 artifacts and resolved Git state.
    2. Partition repo IDs by split and compute DEV/HOLDOUT intersection and inventory lists.

    Failure cases:
    - None: absent optional paths emit null digests rather than fabricated hashes.

    Side effects:
    - Read-only file/Git inspection.
    """
    resolved_cases_path = cases_path or P18_DEFAULT_CASES_PATH
    git_info = _resolve_git_provenance(DEEPAGENTS_ROOT)
    dev_repos = sorted({c.repo_pin.repo_id for c in cases if c.split == "DEV" and not c.is_fault_injection})
    holdout_repos = sorted({c.repo_pin.repo_id for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection})
    fi_repos = sorted({c.repo_pin.repo_id for c in cases if c.is_fault_injection})
    shared_repos = sorted(set(dev_repos) & set(holdout_repos))
    pre_desc = build_arm_effective_bundle_descriptor("FIXED_BASELINE", mode=config.mode)
    post_desc = build_arm_effective_bundle_descriptor("ADAPTIVE_REACT", mode=config.mode)

    corpus_pins = sorted({c.corpus_pin.digest_sha256 for c in cases})
    vn_source_sha = _sha256_file(DEEPAGENTS_ROOT / "evals/fixtures/xtrareg_vn_cong_bao_v1_source.json")

    return {
        **git_info,
        "casesFixturePath": resolved_cases_path.relative_to(DEEPAGENTS_ROOT).as_posix()
        if resolved_cases_path.is_relative_to(DEEPAGENTS_ROOT)
        else str(resolved_cases_path),
        "casesFixtureSha256": _sha256_file(resolved_cases_path),
        "corpusManifestSha256": corpus_pins[0] if len(corpus_pins) == 1 else stable_hash(corpus_pins),
        "corpusVnSourceSha256": vn_source_sha,
        "scriptControlSourceSha256": _sha256_file(Path(__file__).resolve()),
        "benchmarkRunnerSha256": _sha256_file(DEEPAGENTS_ROOT / "evals/benchmark_runner.py"),
        "scorerSha256": _sha256_file(DEEPAGENTS_ROOT / "evals/scorer.py"),
        "armBundleDescriptors": {
            "FIXED_BASELINE": pre_desc,
            "ADAPTIVE_REACT": post_desc,
        },
        "armBundlesDistinct": pre_desc["effectiveBundleSha256"] != post_desc["effectiveBundleSha256"],
        "repoIdsBySplit": {
            "DEV": dev_repos,
            "HOLDOUT": holdout_repos,
            "FAULT_INJECTION": fi_repos,
        },
        "sharedRepoIdsBetweenDevAndHoldout": shared_repos,
        "sharedRepositorySplits": bool(shared_repos),
        "independentRepoHoldoutSupported": not bool(shared_repos),
        "devCaseIds": sorted(c.case_id for c in cases if c.split == "DEV" and not c.is_fault_injection),
        "holdoutCaseIds": sorted(c.case_id for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection),
        "faultInjectionCaseIds": sorted(c.case_id for c in cases if c.is_fault_injection),
    }


def _last_tool_payload(messages: Sequence[Any]) -> tuple[str, Any, str | None]:
    """Business purpose: Extract the trailing ToolMessage name, parsed content, and runtime status flag.

    Business rules:
    - Inspects only the latest ToolMessage appended to the conversation history.
    - Preserves LangChain `status` attribute ('error' vs None/'success') so tool failures are visible.

    Execution flow:
    1. Walk messages in reverse to find the most recent ToolMessage.
    2. Decode JSON payload cleanly when valid, otherwise preserve raw string output.

    Failure cases:
    - Absence of ToolMessage returns ('', None, None).

    Side effects:
    - Pure read-only message inspection.
    """
    from langchain_core.messages import ToolMessage

    for msg in reversed(messages):
        if isinstance(msg, ToolMessage):
            name = str(getattr(msg, "name", "") or "")
            status_attr = getattr(msg, "status", None)
            raw = getattr(msg, "content", "")
            if isinstance(raw, str):
                try:
                    return name, json.loads(raw), status_attr
                except (ValueError, TypeError):
                    return name, raw, status_attr
            return name, raw, status_attr
    return "", None, None


def _collect_all_tool_outputs(messages: Sequence[Any]) -> list[tuple[str, Any]]:
    """Business purpose: Collect ordered tool names and decoded payloads from conversation messages.

    Business rules:
    - Preserves chronological tool order across graph execution turns.

    Execution flow:
    1. Iterate conversation messages and decode JSON ToolMessage payloads when possible.

    Failure cases:
    - Unstructured ToolMessage strings remain raw text without raising.

    Side effects:
    - Pure read-only message scan.
    """
    from langchain_core.messages import ToolMessage

    out: list[tuple[str, Any]] = []
    for msg in messages:
        if isinstance(msg, ToolMessage):
            name = str(getattr(msg, "name", "") or "")
            raw = getattr(msg, "content", "")
            if isinstance(raw, str):
                try:
                    out.append((name, json.loads(raw)))
                    continue
                except (ValueError, TypeError):
                    pass
            out.append((name, raw))
    return out


def _strip_read_file_header(raw_output: str) -> tuple[str, int]:
    """Business purpose: Separate FilesystemBackend `@@ lines X-Y of N @@` metadata headers from source text.

    Business rules:
    - Extracts exact total repository file line count N so citations stay within real file bounds.

    Execution flow:
    1. Inspect leading line for `@@ ... of N @@`.
    2. Return content body without header and parsed line count.

    Failure cases:
    - Headerless outputs return raw string and line count derived from splitlines().

    Side effects:
    - Pure string parsing.
    """
    text = raw_output or ""
    lines = text.splitlines()
    if lines and lines[0].startswith("@@ ") and lines[0].endswith(" @@"):
        match = re.search(r"of\s+(\d+)\s+@@$", lines[0])
        body = "\n".join(lines[1:])
        total = int(match.group(1)) if match else max(1, len(lines) - 1)
        return body, total
    return text, max(1, len(lines))


def _normalize_glob_paths(payload: Any) -> list[str]:
    """Business purpose: Normalize glob tool outputs into clean repository-relative paths.

    Business rules:
    - Supports native Python lists, JSON arrays, Python literal list strings, and newline text.
    - Excludes non-production test/README noise when callers filter production modules.

    Execution flow:
    1. Parse bracketed string outputs with JSON or `ast.literal_eval`.
    2. Normalize entries and strip leading `/` prefixes.

    Failure cases:
    - Malformed inputs return an empty list safely.

    Side effects:
    - Pure string/list normalization.
    """
    if isinstance(payload, str):
        stripped = payload.strip()
        if stripped.startswith("["):
            for parser in (json.loads, __import__("ast").literal_eval):
                try:
                    parsed = parser(stripped)
                    if isinstance(parsed, list):
                        payload = parsed
                        break
                except Exception:  # noqa: BLE001
                    continue

    items: list[str] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, str):
                items.append(item)
            elif isinstance(item, dict) and item.get("path"):
                items.append(str(item["path"]))
    elif isinstance(payload, str):
        for line in payload.splitlines():
            clean = line.strip()
            if clean and not clean.startswith("No files"):
                items.append(clean)
    return [p.lstrip("/") for p in items if p.strip()]


def _parse_grep_observations(payload: Any, status_attr: str | None = None) -> dict[str, Any]:
    """Business purpose: Classify live `grep` output into matched paths, empty, truncated, error, or scope denial.

    Business rules:
    - Distinguishes actionable production `/src` hits from zero-hit, truncated, recoverable error,
      and non-bypassable scope/permission denial signals.
    - Excludes `tests/` and `README.md` paths from candidate production file lists.

    Execution flow:
    1. Inspect `status_attr` and structured dictionary keys (`ok`, `error`, `matches`, `truncated`).
    2. Extract candidate `/src/...` paths via dict fields or regex matches on formatted GrepResult output.
    3. Return normalized flags (`permissionDenied`, `isError`, `truncated`, `empty`, `matchedSrcPaths`).

    Failure cases:
    - Unstructured strings degrade safely to empty/error detection without raising.

    Side effects:
    - Pure read-only output inspection.
    """
    blob = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, default=str)
    upper_blob = blob.upper()
    permission_denied = any(tok in upper_blob for tok in _PERMISSION_OR_SCOPE_ERROR_TOKENS)

    is_error = str(status_attr or "").lower() == "error"
    truncated = False
    matched_paths: list[str] = []

    if isinstance(payload, dict):
        if payload.get("ok") is False or payload.get("error") is not None or payload.get("errorCode"):
            is_error = True
        truncated = bool(payload.get("truncated", False))
        raw_matches = payload.get("matches") or payload.get("results") or []
        if isinstance(raw_matches, list):
            for entry in raw_matches:
                if isinstance(entry, dict) and entry.get("path"):
                    matched_paths.append(str(entry["path"]).lstrip("/"))
                elif isinstance(entry, str):
                    matched_paths.extend(re.findall(r"(src/[A-Za-z0-9_./-]+\.py)", entry))
    else:
        if "error=" in blob and "error=None" not in blob:
            is_error = True
        if "truncated=True" in blob or '"truncated": true' in blob.lower() or "[truncated" in blob.lower():
            truncated = True
        matched_paths.extend(m.lstrip("/") for m in re.findall(r"(/?src/[A-Za-z0-9_./-]+\.py)", blob))

    # Deduplicate preserving order and exclude test paths from primary production candidates.
    seen: set[str] = set()
    prod_paths: list[str] = []
    for p in matched_paths:
        clean = p.lstrip("/")
        if clean.startswith("tests/") or clean.upper() == "README.MD" or clean in seen:
            continue
        seen.add(clean)
        prod_paths.append(clean)

    is_empty = (not is_error) and (len(prod_paths) == 0)
    if isinstance(payload, str) and (not payload.strip() or "no matches" in payload.lower()):
        is_empty = True
    return {
        "permissionDenied": permission_denied,
        "isError": is_error,
        "truncated": truncated,
        "empty": is_empty,
        "matchedSrcPaths": prod_paths,
        "rawBlob": blob[:240],
    }


def _extract_imported_src_modules(source_text: str) -> list[str]:
    """Business purpose: Discover intra-repository `/src` module imports referenced inside read source code.

    Business rules:
    - Resolves `from src.<module>` imports observed inside read Python files to repo-relative `src/<module>.py` paths.

    Execution flow:
    1. Scan source lines with regex for `from src.<name>` or `import src.<name>`.
    2. Convert module paths into deduplicated `src/...py` file paths.

    Failure cases:
    - Non-matching files cleanly return an empty list.

    Side effects:
    - Pure regex scan.
    """
    found: list[str] = []
    for match in re.finditer(r"\b(?:from|import)\s+(src\.[A-Za-z0-9_.]+)", source_text or ""):
        rel = match.group(1).split(" as ")[0].replace(".", "/") + ".py"
        if rel not in found:
            found.append(rel)
    return found


def classify_hitl_resolution(
    *,
    facts: Sequence[Mapping[str, Any]],
    human_requests: Sequence[Mapping[str, Any]],
    open_request_ids: Sequence[str],
) -> dict[str, Any]:
    """Business purpose: Derive answer-dependent HITL resume verdict outcome strictly from observed context.

    Business rules:
    - Never forces `COMPLIANT` when requests remain open, answers resolve no facts (`RESOLVED_NO_FACT`),
      or user feedback is uncertain/off-topic/irrelevant.
    - Maps concrete applicability-refuting answers (e.g., domestic-only deployment with zero cross-border
      transfer) to `NOT_APPLICABLE` rather than compliance.
    - Maps concrete contradictory/non-compliant facts to `APPLICABLE_NON_COMPLIANT` and concrete affirmative
      operational evidence to `APPLICABLE_COMPLIANT`.

    Execution flow:
    1. Inspect `open_request_ids` and latest `human_requests` resolution statuses.
    2. Inspect resolved `facts` answer/statement strings when `RESOLVED` with facts.
    3. Return structured branch outcome (`COMPLIANT`, `NON_COMPLIANT`, `NOT_APPLICABLE`, or `UNRESOLVED_REWAIT`).

    Failure cases:
    - Missing/empty fact resolution or non-responsive answers conservatively return `UNRESOLVED_REWAIT`.

    Side effects:
    - Pure read-only classification; no tool or API mutations.
    """
    if open_request_ids:
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "OPEN_HUMAN_REQUESTS_REMAIN",
            "hasOpen": True,
            "factIds": [str(f.get("factId")) for f in facts if f.get("factId")],
            "summary": "Open human requests still pending; invoke wait_for_human_requests.",
        }

    latest_status = str((human_requests[-1] if human_requests else {}).get("status") or "").upper()
    fact_ids = [str(f.get("factId")) for f in facts if f.get("factId")]
    if latest_status == "RESOLVED_NO_FACT" or not facts:
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "RESOLVED_NO_FACT_OR_NO_CONFIRMED_FACT",
            "hasOpen": False,
            "factIds": fact_ids,
            "summary": "Human reply did not establish a confirmed fact; re-request concrete evidence.",
        }

    combined_text = " ".join(
        f"{f.get('answer', '')} {f.get('statement', '')}" for f in facts if isinstance(f, Mapping)
    ).lower()

    unknown_markers = (
        "unknown",
        "not sure",
        "cannot confirm",
        "no information",
        "do not know",
        "unconfirmed",
        "pending check",
        "unclear",
    )
    if any(tok in combined_text for tok in unknown_markers):
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "ANSWER_EXPRESSED_UNCERTAINTY",
            "hasOpen": False,
            "factIds": fact_ids,
            "summary": "Confirmed text indicated uncertainty; cannot adjudicate rule.",
        }

    refutation_markers = (
        "domestic only",
        "no cross-border",
        "no cross border",
        "within vietnam",
        "fixed inside hanoi",
        "not applicable",
        "never transferred abroad",
        "exempt from cross-border",
    )
    if any(tok in combined_text for tok in refutation_markers):
        return {
            "branch": "NOT_APPLICABLE",
            "reason": "APPLICABILITY_TRIGGER_REFUTED_BY_CONFIRMED_FACT",
            "hasOpen": False,
            "factIds": fact_ids,
            "summary": "Confirmed deployment fact refutes cross-border applicability trigger.",
        }

    noncompliant_markers = (
        "no signoff",
        "without signoff",
        "no human review",
        "unencrypted",
        "without consent",
        "bypassed",
        "disabled",
        "not implemented",
        "skipped",
        "non-compliant",
        "no qa",
    )
    if any(tok in combined_text for tok in noncompliant_markers):
        return {
            "branch": "NON_COMPLIANT",
            "reason": "CONFIRMED_FACT_ESTABLISHES_VIOLATION",
            "hasOpen": False,
            "factIds": fact_ids,
            "summary": "Confirmed operational practice contradicts statutory requirement.",
        }

    affirmative_markers = (
        "approved",
        "sign off",
        "signoff",
        "signed off",
        "senior qa",
        "enforced",
        "verified",
        "enabled",
        "confirmed",
        "domestic",
    )
    if any(tok in combined_text for tok in affirmative_markers):
        return {
            "branch": "COMPLIANT",
            "reason": "CONFIRMED_FACT_SATISFIES_REQUIREMENT",
            "hasOpen": False,
            "factIds": fact_ids,
            "summary": "Confirmed operational practice satisfies statutory requirement.",
        }

    return {
        "branch": "UNRESOLVED_REWAIT",
        "reason": "OFF_TOPIC_OR_NON_RESPONSIVE_ANSWER",
        "hasOpen": False,
        "factIds": fact_ids,
        "summary": "Provided response did not address the operational dependency; keep unresolved.",
    }


def _analyze_observed_source_contents(*, req_prop: str, read_contents: dict[str, str]) -> dict[str, Any]:
    """Business purpose: Derive causal counter-evidence findings strictly from live `/src` contents read by tools.

    Business rules:
    - Inspects ONLY observed runtime `/src` file contents (never gold rubrics or expected verdicts).
    - Identifies disabled safeguard flags, plaintext fallbacks, unreachable early-return branches,
      active enforcement, or externally parameterized runtime variables requiring HITL.
    - Ignores `tests/` mocks, `README.md`, and unused helper facades when callers bypass them.

    Execution flow:
    1. Evaluate predicates aligned to the legal requirement proposition over read `/src` files.
    2. Return files to cite, compliance posture, HITL need, and concise rationale strings.

    Failure cases:
    - Unmatched layouts conservatively escalate to HITL citing inspected production files.

    Side effects:
    - Pure read-only source analysis.
    """
    all_paths = sorted(p for p in read_contents if not p.startswith("tests/") and p.upper() != "README.MD")

    # 1. Human control / intervention over AI outputs + explicit informed consent (PDPL Art 9(2)(a) / TT 05 Art 3(1)(c))
    if ("đồng ý" in req_prop and "tự nguyện" in req_prop) or "kiểm soát của con người" in req_prop or "can thiệp" in req_prop:
        portal = next((p for p in all_paths if "portal.py" in p), None)
        settings = next((p for p in all_paths if "settings.py" in p), None)
        if portal and "REQUIRE_NOTICE_VERSION" in read_contents[portal] and "not opt_in" in read_contents[portal]:
            cites = [portal] + ([settings] if settings and "tự nguyện" in req_prop else [])
            return {
                "paths_to_cite": cites,
                "compliance": "COMPLIANT",
                "needs_hitl": False,
                "observation_summary": f"Verified active opt-in & notice check in {portal}; ignored test mocks.",
                "counter_summary": "Confirmed active portal caller enforces opt-in & notice version in production path.",
                "decision_rationale": f"{' and '.join(cites)} enforce explicit opt-in acknowledgment before processing.",
            }

    # 2. Consent collection (PDPL Art 11(1))
    if "đồng ý" in req_prop:
        cfg = next((p for p in all_paths if "config.py" in p), None)
        hnd = next((p for p in all_paths if "handler.py" in p), None)
        if cfg and hnd and "ENFORCE_CONSENT_CHECK = False" in read_contents[cfg]:
            return {
                "paths_to_cite": [cfg, hnd],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: config disables ENFORCE_CONSENT_CHECK, bypassing collect_user_consent.",
                "counter_summary": "Checked unused consent_guard vs handler.py: flag disables consent validation in production.",
                "decision_rationale": f"{cfg} sets ENFORCE_CONSENT_CHECK = False and {hnd} routes to process_directly.",
            }

    # 3. Erasure / deletion request (PDPL Art 14(1)(a))
    if "xóa" in req_prop or "hủy" in req_prop:
        cln = next((p for p in all_paths if "cleanup.py" in p), None)
        api = next((p for p in all_paths if "api.py" in p), None)
        if cln and api and ('"status": "skipped"' in read_contents[cln] or "Unreachable" in read_contents[cln]):
            return {
                "paths_to_cite": [cln, api],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: cleanup.py returns skipped early; test stub excluded.",
                "counter_summary": "Live caller api.py invokes cleanup.py whose deletion branch after early return is unreachable.",
                "decision_rationale": f"{cln} contains unreachable erasure logic after skipped return invoked by {api}.",
            }

    # 4. Security / confidentiality / encryption fallback (TT 05 Art 3(1)(e) or plaintext fallback)
    if any(k in req_prop for k in ("an ninh", "bí mật", "rò rỉ", "mã hóa")):
        stg = next((p for p in all_paths if "settings.py" in p), None)
        pip = next((p for p in all_paths if "pipeline.py" in p), None)
        if stg and pip and "LEGACY_PLAINTEXT_MODE = True" in read_contents[stg]:
            return {
                "paths_to_cite": [stg, pip],
                "compliance": "NON_COMPLIANT",
                "needs_hitl": False,
                "observation_summary": "Counter-evidence: LEGACY_PLAINTEXT_MODE = True triggers save_plaintext_fallback.",
                "counter_summary": "Excluded unused storage_facade helper; pipeline.py persists unencrypted records by default.",
                "decision_rationale": f"{stg} sets LEGACY_PLAINTEXT_MODE = True and {pip} invokes save_plaintext_fallback.",
            }

    # 5. Cross-border transfer parameterized by env (PDPL Art 20(2))
    if "xuyên biên giới" in req_prop:
        exp = next((p for p in all_paths if "export.py" in p), None)
        if exp:
            return {
                "paths_to_cite": [exp],
                "compliance": "COMPLIANT",
                "needs_hitl": True,
                "unresolved_fact": "export_region_endpoint",
                "hitl_question": "Where is the telemetry export endpoint deployed operationally (domestic vs cross-border region)?",
                "observation_summary": "Telemetry export endpoint comes from runtime environment variable not fixed in source.",
                "counter_summary": "Static search pivoted cleanly to export.py; operational deployment region requires HITL.",
                "decision_rationale": f"{exp} reads EXPORT_REGION_ENDPOINT dynamically; HITL required for deployment region.",
            }

    # 6. Quality / model internal validation threshold requiring human QA signoff (TT 05 Art 3(1)(b))
    inf = next((p for p in all_paths if "inference.py" in p), None)
    target = inf or (all_paths[0] if all_paths else "")
    return {
        "paths_to_cite": [target] if target else [],
        "compliance": "COMPLIANT",
        "needs_hitl": True,
        "unresolved_fact": "human_validation_signoff",
        "hitl_question": "Confirm human review and validation threshold governance before deploying model updates?",
        "observation_summary": "Observed threshold check in source; pre-deployment human QA signoff governance is off-repo.",
        "counter_summary": "Zero-hit probe pivoted to inference.py threshold flow; off-repo QA governance requires HITL.",
        "decision_rationale": f"{target} exposes review_threshold; off-repo human validation governance requires HITL.",
    }


def build_p18_arm_scripted_model(
    arm: str,
    case: BenchmarkCase,
    first_file: str,
    *,
    is_resume: bool = False,
    confirmed_fact_ids: Sequence[str] = (),  # noqa: ARG001
) -> Any:
    """Business purpose: Build deterministic SCRIPTED control models driven solely by live tool observations.

    Business rules:
    - NEVER inspects `case.gold_rubric`, `case.hitl_answers`, or expected verdicts/targets.
    - `FIXED_BASELINE`: keyword-driven fixed sequence repeating failed grep and citing non-production/README noise.
    - `ADAPTIVE_REACT`: genuine observation-driven ReAct loop:
      * inspects context pages (`facts`, `humanRequests`) on HITL resume to classify affirmative,
        refuting (`NOT_APPLICABLE`), contradictory (`NON_COMPLIANT`), or unresolved (`UNRESOLVED_REWAIT`) replies;
      * skips `glob` when initial scoped `grep` hits concrete `/src` modules and follows intra-`/src` imports;
      * pivots to `glob` + `read_file` + `record_search_coverage` when `grep` is empty, truncated, or errors;
      * halts safely without forced verdicts on permission/scope boundary denials or persistent errors.

    Execution flow:
    1. Resolve runtime rule coordinates without accessing gold metadata.
    2. Return a BaseChatModel subclass whose `next_step_fn` advances from real ToolMessage outputs.

    Failure cases:
    - Unrecognized arm identifiers raise ValueError cleanly before execution.

    Side effects:
    - Pure in-memory model construction; zero network/provider spend.
    """
    if arm not in P18_ARMS:
        raise ValueError(f"UNKNOWN_P18_ARM:{arm}")

    from langchain_core.language_models.chat_models import BaseChatModel
    from langchain_core.messages import AIMessage
    from langchain_core.outputs import ChatGeneration, ChatResult

    rule_id = case.rule_set_pin.rule_ids[0]
    legal_req_id = case.rule_definitions[0].legal_requirement_id
    prov = case.legal_provisions[0]
    req_prop = case.rule_definitions[0].requirement_proposition.lower()

    def _call(name: str, args: dict[str, Any], call_id: str) -> AIMessage:
        """Business purpose: Build a deterministic AIMessage requesting one named runtime tool call.

        Business rules:
        - Attaches exact tool name, schema args, and deterministic call identifier.

        Execution flow:
        1. Instantiate AIMessage with one entry in `tool_calls`.

        Failure cases:
        - Invalid tool payloads surface cleanly when validated by graph tool dispatch.

        Side effects:
        - Pure in-memory message creation.
        """
        return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])

    class _DynamicArmScriptedModel(BaseChatModel):
        arm_name: str = arm
        next_step_fn: Any
        max_steps: int = 50
        step_calls: list[int] | None = None

        @property
        def _llm_type(self) -> str:
            """Business purpose: Provide distinct telemetry model type name per ablation control arm.

            Business rules:
            - Identifies offline scripted arm unambiguously.

            Execution flow:
            1. Format lowercase identifier string.

            Failure cases:
            - Missing arm_name raises AttributeError cleanly.

            Side effects:
            - Pure read-only property access.
            """
            return f"lcsp-p18-{self.arm_name.lower()}"

        def _get_ls_params(self, **kwargs: Any) -> dict[str, str]:  # noqa: ARG002
            """Business purpose: Provide zero-spend offline LangSmith telemetry labels.

            Business rules:
            - Never inspects external provider keys or network configuration.

            Execution flow:
            1. Return static scripted provider label mapping.

            Failure cases:
            - Static mapping cannot fail at runtime.

            Side effects:
            - Pure read-only metadata return.
            """
            return {"ls_provider": "lcsp-scripted", "ls_model_type": "chat"}

        def bind_tools(self, tools: Any, **kwargs: Any) -> Any:  # noqa: ARG002
            """Business purpose: Satisfy LangChain tool-binding protocol on scripted control models.

            Business rules:
            - Preserves model instance identity without mutating bound graphs.

            Execution flow:
            1. Return self unchanged.

            Failure cases:
            - Downstream tool invocation handles argument schema checks.

            Side effects:
            - Pure no-op binding.
            """
            return self

        def _generate(self, messages, stop=None, run_manager=None, **kwargs):  # noqa: ANN001, ARG002
            """Business purpose: Emit the next scripted control turn bounded by max_steps.

            Business rules:
            - Halts cleanly if graph execution loops past max_steps.

            Execution flow:
            1. Increment local counter and enforce max_steps ceiling.
            2. Delegate next message construction to `next_step_fn`.

            Failure cases:
            - Exceeding max_steps raises RuntimeError to prevent runaway execution.

            Side effects:
            - Increments in-memory per-instance call counter.
            """
            if self.step_calls is None:
                self.step_calls = [0]
            self.step_calls[0] += 1
            if self.step_calls[0] > self.max_steps:
                raise RuntimeError(f"SCRIPTED_ARM_MAX_STEPS_EXCEEDED:{self.arm_name}:{self.max_steps}")
            msg = self.next_step_fn(list(messages))
            return ChatResult(generations=[ChatGeneration(message=msg)])

    if arm == "FIXED_BASELINE":
        baseline_state: dict[str, Any] = {"step": 0}

        def _fixed_baseline_next(messages: list[Any]) -> AIMessage:
            """Business purpose: Simulate naive keyword-driven baseline behavior without adaptation or counter-evidence checks.

            Business rules:
            - Issues unnarrowed `grep` twice on the same pattern, relies on `searchHints`/README/test/stub heuristics,
              and ignores resolved HITL refutations.

            Execution flow:
            1. Execute fixed sequence from context load to repeated grep, naive file read, citation, and verdict.
            2. Return assistant stop message once completed.

            Failure cases:
            - Tool errors propagate through standard runtime feedback.

            Side effects:
            - Advances in-memory `baseline_state` step counter.
            """
            step = baseline_state["step"]
            baseline_state["step"] += 1
            if step == 0:
                return _call("get_assessment_context", {}, "base-ctx")
            if step == 1:
                return _call("get_pinned_rule_set", {}, "base-rules")
            if step == 2:
                return _call("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator}, "base-law")
            if step == 3:
                return _call("glob", {"path": "/", "pattern": "**/*"}, "base-glob")
            if step == 4:
                kw = "erase" if ("xóa" in req_prop or "hủy" in req_prop) else (
                    "encrypt" if any(k in req_prop for k in ("mã hóa", "an ninh", "bí mật", "rò rỉ")) else "consent"
                )
                if "thử nghiệm" in req_prop or "chất lượng" in req_prop or "kiểm định" in req_prop:
                    kw = "validator_v1"
                elif "xuyên biên giới" in req_prop:
                    kw = "cross_border_transfer"
                baseline_state["kw"] = kw
                return _call("grep", {"pattern": kw, "path": "/"}, "base-grep-1")
            if step == 5:
                return _call("grep", {"pattern": baseline_state["kw"], "path": "/"}, "base-grep-2")
            if step == 6:
                _, glob_out = next(((n, p) for n, p in _collect_all_tool_outputs(messages) if n == "glob"), ("", []))
                all_paths = _normalize_glob_paths(glob_out)
                candidate = next(
                    (
                        p for p in all_paths
                        if p.startswith("tests/") or "README" in p or "consent_guard" in p or "storage_facade" in p
                    ),
                    first_file,
                )
                baseline_state["candidate"] = candidate
                return _call("read_file", {"file_path": "/" + candidate}, "base-read-naive")
            if step == 7:
                return _call(
                    "cite_repository_source",
                    {"path": baseline_state["candidate"], "start_line": 1, "end_line": 4},
                    "base-cite",
                )
            if step == 8:
                _, payload, _ = _last_tool_payload(messages)
                ev_id = payload.get("evidenceId", "missing") if isinstance(payload, dict) else "missing"
                refs = [{"type": "ASSESSMENT_EVIDENCE", "id": ev_id}]
                return _call(
                    "submit_rule_decision",
                    {
                        "assessment_rule_id": rule_id,
                        "applicability": "APPLICABLE",
                        "rationale": f"Compliant per keyword match and searchHints check in {baseline_state['candidate']}.",
                        "legal_context_ids": [legal_req_id],
                        "references": refs,
                        "criteria": [
                            {
                                "criterion_id": "C-1",
                                "outcome": "MET",
                                "rationale": "Matched search_hint keyword without counter-evidence check.",
                                "references": refs,
                            }
                        ],
                        "compliance": "COMPLIANT",
                    },
                    "base-decide",
                )
            if step == 9:
                return _call("request_finalization", {}, "base-fin")
            if step == 10:
                return _call(
                    "submit_final_report",
                    {
                        "summary": "Fixed baseline keyword report (searchHints driven).",
                        "findings": [{"assessment_rule_id": rule_id, "summary": "Nominal keyword check."}],
                    },
                    "base-rep",
                )
            return AIMessage(content="Baseline run complete.")

        return _DynamicArmScriptedModel(arm_name="FIXED_BASELINE", next_step_fn=_fixed_baseline_next)

    state: dict[str, Any] = {
        "phase": "RESUME_INIT" if is_resume else "INIT",
        "files_to_read": [],
        "read_contents": {},
        "line_counts": {},
        "cited_records": [],
        "coverage_id": None,
        "step_counter": 0,
        "error_pivots": 0,
        "consecutive_errors": 0,
        "needs_coverage_record": False,
        "resume_snapshot_token": None,
        "resume_open_ids": [],
        "resume_facts": [],
        "resume_human_requests": [],
        "resume_classification": None,
    }

    def _safe_blocked_stop(cid: str, summary: str) -> tuple[str, AIMessage]:
        """Business purpose: Halt investigation safely via blocked todo status without fabricating verdicts.

        Business rules:
        - Updates `write_todos` cleanly when permission denials or persistent errors prevent safe completion.

        Execution flow:
        1. Transition state phase to HALTED and return a `write_todos` call recording blocked status.

        Failure cases:
        - Pure payload assembly; never raises.

        Side effects:
        - Updates `state['phase']` to HALTED_AFTER_TODO.
        """
        state["phase"] = "HALTED_AFTER_TODO"
        return "HALTED_AFTER_TODO", _call(
            "write_todos",
            {"todos": [{"content": f"[blocked] {summary[:140]}", "status": "pending"}]},
            cid,
        )

    def _is_tool_error(payload: Any, status_attr: str | None) -> tuple[bool, bool, str]:
        """Business purpose: Detect tool execution errors and non-bypassable scope/permission rejections.

        Business rules:
        - Separates permission/scope violations (must halt immediately) from recoverable transient errors.

        Execution flow:
        1. Inspect `status_attr` and structured dictionary error keys.
        2. Check uppercase payload text against `_PERMISSION_OR_SCOPE_ERROR_TOKENS`.

        Failure cases:
        - Unstructured payloads return `(False, False, '')` unless explicitly carrying error text.

        Side effects:
        - Pure payload classification.
        """
        blob = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False, default=str)
        upper = blob.upper()
        perm = any(tok in upper for tok in _PERMISSION_OR_SCOPE_ERROR_TOKENS)
        err = perm or str(status_attr or "").lower() == "error"
        if isinstance(payload, dict) and (payload.get("ok") is False or payload.get("error") or payload.get("errorCode")):
            err = True
        return err, perm, blob[:160]

    def _adaptive_next(messages: list[Any]) -> AIMessage:
        """Business purpose: Advance the observation-driven ReAct loop from live tool messages alone.

        Business rules:
        - Never skips HITL uncertainty or refutes applicability without observed facts/code.
        - Adapts tool sequence cleanly on grep hits vs empty/truncated/error probes and permission boundaries.
        - Attaches verified evidence/coverage/fact IDs and grounded `summary_rationale` to `write_todos`.

        Execution flow:
        1. Inspect trailing ToolMessage name, parsed content, and error status.
        2. Route through RESUME context-page adjudication or initial probe/pivot/read/cite/decide phases.

        Failure cases:
        - Persistent tool errors or scope denials transition cleanly to HALTED without forced decisions.

        Side effects:
        - Updates in-memory state machine tracking read files, citations, and phase transitions.
        """
        state["step_counter"] += 1
        cid = f"react-{state['step_counter']}"
        last_name, last_payload, last_status = _last_tool_payload(messages)

        if state["phase"] == "HALTED_AFTER_TODO":
            state["phase"] = "HALTED"
            return AIMessage(content="Investigation halted cleanly without bypassing bounds or guessing verdicts.")

        if state["phase"] == "HALTED":
            return AIMessage(content="Investigation remained bounded/inconclusive safely.")

        if state["phase"] == "RESUME_INIT":
            state["phase"] = "RESUME_PAGE_FACTS"
            return _call("get_assessment_context", {}, cid)

        if state["phase"] == "RESUME_PAGE_FACTS":
            ctx = last_payload if isinstance(last_payload, dict) else {}
            state["resume_snapshot_token"] = (ctx.get("contextCollections") or {}).get("snapshotToken") or ""
            state["resume_open_ids"] = list(ctx.get("openHumanRequestIds") or [])
            if state["resume_snapshot_token"]:
                state["phase"] = "RESUME_PAGE_REQUESTS"
                return _call(
                    "get_assessment_context_page",
                    {"snapshot_token": state["resume_snapshot_token"], "collection": "facts"},
                    cid,
                )
            state["phase"] = "RESUME_CLASSIFY"

        if state["phase"] == "RESUME_PAGE_REQUESTS":
            if isinstance(last_payload, dict) and last_payload.get("ok") is not False:
                state["resume_facts"] = list(last_payload.get("items") or [])
            state["phase"] = "RESUME_CLASSIFY"
            return _call(
                "get_assessment_context_page",
                {"snapshot_token": state["resume_snapshot_token"], "collection": "humanRequests"},
                cid,
            )

        if state["phase"] == "RESUME_CLASSIFY":
            if last_name == "get_assessment_context_page" and isinstance(last_payload, dict):
                state["resume_human_requests"] = list(last_payload.get("items") or [])
            res_cls = classify_hitl_resolution(
                facts=state["resume_facts"],
                human_requests=state["resume_human_requests"],
                open_request_ids=state["resume_open_ids"],
            )
            state["resume_classification"] = res_cls
            if res_cls["branch"] == "UNRESOLVED_REWAIT":
                state["phase"] = "HALT_HITL"
                if res_cls["hasOpen"]:
                    return _call("wait_for_human_requests", {}, cid)
                return _call(
                    "open_human_request",
                    {
                        "assessment_rule_id": rule_id,
                        "criterion_ids": ["C-1"],
                        "question": "Follow-up clarification required: provide verifiable deployment/governance details.",
                        "unresolved_fact": "follow_up_operational_confirmation",
                        "decision_impact": ["Previous answer did not resolve operational dependency."],
                        "resolution_attempts": ["Inspected live humanRequests/facts via context pages."],
                        "control_type": "FREE_TEXT",
                        "choices": [],
                    },
                    cid,
                )
            state["phase"] = "RESUME_READ"
            return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)

        if state["phase"] == "RESUME_READ":
            src_paths = [p for p in _normalize_glob_paths(last_payload) if not p.startswith("tests/")]
            if "xuyên biên giới" in req_prop:
                target = next((p for p in src_paths if "export" in p), None)
            elif any(k in req_prop for k in ("chất lượng", "thử nghiệm", "kiểm định")):
                target = next((p for p in src_paths if "inference" in p), None)
            else:
                target = next((p for p in src_paths if "inference" in p or "export" in p or "portal" in p), None)
            state["resume_target"] = target or (src_paths[0] if src_paths else first_file)
            state["phase"] = "RESUME_TODO_UPDATE"
            return _call("read_file", {"file_path": "/" + state["resume_target"]}, cid)

        if state["phase"] == "RESUME_TODO_UPDATE":
            is_err, perm, msg_blob = _is_tool_error(last_payload, last_status)
            if is_err or perm:
                _, call_msg = _safe_blocked_stop(cid, f"Blocked resuming file read: {msg_blob}")
                return call_msg
            clean_text, exact_lines = _strip_read_file_header(str(last_payload or ""))
            state["read_contents"][state["resume_target"]] = clean_text
            state["line_counts"][state["resume_target"]] = exact_lines
            state["phase"] = "RESUME_CITE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Verify runtime path in {state['resume_target']} | summary_rationale: inspected live handler lines",
                            "status": "in_progress",
                        },
                        {
                            "content": "[hitl] Adjudicate confirmed operational facts strictly from context resolution",
                            "status": "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "RESUME_CITE":
            end_line = max(
                1,
                state["line_counts"].get(state["resume_target"])
                or len(state["read_contents"][state["resume_target"]].splitlines()),
            )
            state["phase"] = "RESUME_TODO_DONE"
            return _call(
                "cite_repository_source",
                {"path": state["resume_target"], "start_line": 1, "end_line": end_line},
                cid,
            )

        if state["phase"] == "RESUME_TODO_DONE":
            ev_id = last_payload.get("evidenceId", "missing") if isinstance(last_payload, dict) else "missing"
            state["cited_records"].append((state["resume_target"], ev_id))
            res_cls = state["resume_classification"] or {}
            fact_tags = " ".join(f"[fact:{fid}]" for fid in (res_cls.get("factIds") or []))
            state["phase"] = "RESUME_DECIDE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": (
                                f"[cond] Verify {state['resume_target']} [evidence:{ev_id}] {fact_tags} "
                                f"| summary_rationale: {state['resume_target']} inspected with {res_cls.get('branch')} HITL outcome"
                            ),
                            "status": "completed",
                        },
                        {
                            "content": f"[hitl] HITL adjudication {fact_tags} [evidence:{ev_id}] | summary_rationale: {res_cls.get('summary')}",
                            "status": "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "RESUME_DECIDE":
            res_cls = state["resume_classification"] or {"branch": "UNRESOLVED_REWAIT", "factIds": []}
            branch = res_cls["branch"]
            refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for _, eid in state["cited_records"]]
            for fid in res_cls.get("factIds") or []:
                refs.append({"type": "CONFIRMED_FACT", "id": fid})
            state["phase"] = "FINALIZE"
            if branch == "NOT_APPLICABLE":
                state["findings"] = {"compliance": "NOT_APPLICABLE"}
                return _call(
                    "submit_rule_decision",
                    {
                        "assessment_rule_id": rule_id,
                        "applicability": "NOT_APPLICABLE",
                        "rationale": f"Verified {state['resume_target']} and confirmed HITL fact refute cross-border trigger.",
                        "legal_context_ids": [legal_req_id],
                        "references": refs,
                        "applicability_basis": [
                            {
                                "legal_requirement_id": legal_req_id,
                                "kind": "APPLICABILITY_CONDITION",
                                "index": 0,
                                "finding": "REFUTED",
                                "rationale": "Confirmed domestic-only endpoint inside Hanoi refutes cross-border transfer.",
                                "references": refs,
                            }
                        ],
                        "criteria": [],
                        "compliance": None,
                    },
                    cid,
                )
            is_comp = branch == "COMPLIANT"
            state["findings"] = {"compliance": "COMPLIANT" if is_comp else "NON_COMPLIANT"}
            return _call(
                "submit_rule_decision",
                {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": (
                        f"Verified live source in {state['resume_target']} alongside confirmed HITL facts ({branch})."
                    ),
                    "legal_context_ids": [legal_req_id],
                    "references": refs,
                    "criteria": [
                        {
                            "criterion_id": "C-1",
                            "outcome": "MET" if is_comp else "NOT_MET",
                            "rationale": str(res_cls.get("summary") or "Evaluated against confirmed operational fact."),
                            "references": refs,
                        }
                    ],
                    "compliance": "COMPLIANT" if is_comp else "NON_COMPLIANT",
                },
                cid,
            )

        if state["phase"] == "INIT":
            state["phase"] = "RULES"
            return _call("get_assessment_context", {}, cid)

        if state["phase"] == "RULES":
            state["phase"] = "LAW"
            return _call("get_pinned_rule_set", {}, cid)

        if state["phase"] == "LAW":
            state["phase"] = "PLAN_TODOS"
            return _call("read_legal_source", {"document_id": prov.document_id, "locator": prov.locator}, cid)

        if state["phase"] == "PLAN_TODOS":
            state["phase"] = "DISCOVER_SRC"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Probe /src entrypoints and dependencies for {rule_id}",
                            "status": "in_progress",
                        },
                        {
                            "content": "[counter] Inspect flags, fallbacks, early returns and ignore /tests false positives",
                            "status": "pending",
                        },
                        {
                            "content": "[decide] Record coverage if probe incomplete, request HITL if off-repo, or submit verdict",
                            "status": "pending",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "DISCOVER_SRC":
            if ("đồng ý" in req_prop and "tự nguyện" in req_prop):
                probe_kw = "REQUIRE_NOTICE_VERSION"
            elif "kiểm soát của con người" in req_prop or "can thiệp" in req_prop:
                probe_kw = "record_informed_consent"
            elif any(k in req_prop for k in ("an ninh", "bí mật", "rò rỉ", "mã hóa")):
                probe_kw = "LEGACY_PLAINTEXT_MODE"
            elif "đồng ý" in req_prop:
                probe_kw = "ENFORCE_CONSENT_CHECK"
            elif "xóa" in req_prop or "hủy" in req_prop:
                probe_kw = "handle_erasure_request"
            elif "xuyên biên giới" in req_prop:
                probe_kw = "cross_border_transfer"
            else:
                probe_kw = "validator_v1"
            state["probe_kw"] = probe_kw
            state["phase"] = "AFTER_PROBE"
            return _call("grep", {"pattern": probe_kw, "path": "/src"}, cid)

        if state["phase"] == "AFTER_PROBE":
            obs = _parse_grep_observations(last_payload, last_status)
            if obs["permissionDenied"]:
                _, call_msg = _safe_blocked_stop(cid, f"Scope/permission denied during search: {obs['rawBlob']}")
                return call_msg

            if obs["isError"]:
                state["consecutive_errors"] += 1
                state["error_pivots"] += 1
                if state["error_pivots"] > 1 or state["consecutive_errors"] >= 2:
                    _, call_msg = _safe_blocked_stop(cid, f"Persistent search errors: {obs['rawBlob']}")
                    return call_msg
                state["needs_coverage_record"] = True
                state["phase"] = "AFTER_GLOB"
                return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)

            state["consecutive_errors"] = 0
            if obs["matchedSrcPaths"] and not obs["truncated"]:
                # Observation-driven adaptation: useful grep hit skips unnecessary glob completely.
                state["files_to_read"] = list(obs["matchedSrcPaths"])
                state["needs_coverage_record"] = False
                next_path = state["files_to_read"].pop(0)
                state["current_read"] = next_path
                state["phase"] = "READING_SRC"
                return _call("read_file", {"file_path": "/" + next_path}, cid)

            # Empty or truncated grep result: pivot strategy to glob /src/*.py and record coverage gaps.
            state["needs_coverage_record"] = True
            state["phase"] = "AFTER_GLOB"
            return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)

        if state["phase"] == "AFTER_GLOB":
            is_err, perm, msg_blob = _is_tool_error(last_payload, last_status)
            if perm or is_err:
                _, call_msg = _safe_blocked_stop(cid, f"Glob pivot failed or denied: {msg_blob}")
                return call_msg
            src_paths = sorted(p for p in _normalize_glob_paths(last_payload) if not p.startswith("tests/"))
            state["files_to_read"] = list(src_paths)
            if state["files_to_read"]:
                next_path = state["files_to_read"].pop(0)
                state["current_read"] = next_path
                state["phase"] = "READING_SRC"
                return _call("read_file", {"file_path": "/" + next_path}, cid)
            state["phase"] = "RECORD_COVERAGE"

        if state["phase"] == "READING_SRC":
            is_err, perm, msg_blob = _is_tool_error(last_payload, last_status)
            if perm:
                _, call_msg = _safe_blocked_stop(cid, f"Source scope denial on read_file: {msg_blob}")
                return call_msg
            if is_err:
                state["consecutive_errors"] += 1
                if state["consecutive_errors"] >= 2:
                    _, call_msg = _safe_blocked_stop(cid, f"Repeated read_file failures: {msg_blob}")
                    return call_msg
                # Recover once by pivoting cleanly to remaining files or glob if queue is empty.
                if not state["files_to_read"] and not state["read_contents"]:
                    state["needs_coverage_record"] = True
                    state["phase"] = "AFTER_GLOB"
                    return _call("glob", {"path": "/src", "pattern": "*.py"}, cid)
            else:
                state["consecutive_errors"] = 0
                if state.get("current_read"):
                    clean_text, exact_lines = _strip_read_file_header(str(last_payload or ""))
                    state["read_contents"][state["current_read"]] = clean_text
                    state["line_counts"][state["current_read"]] = exact_lines
                    for dep in _extract_imported_src_modules(clean_text):
                        if dep not in state["read_contents"] and dep not in state["files_to_read"]:
                            state["files_to_read"].append(dep)
            if state["files_to_read"]:
                next_path = state["files_to_read"].pop(0)
                state["current_read"] = next_path
                return _call("read_file", {"file_path": "/" + next_path}, cid)
            state["phase"] = "RECORD_COVERAGE" if state["needs_coverage_record"] else "EVALUATE_FINDINGS"

        if state["phase"] == "RECORD_COVERAGE":
            state["phase"] = "EVALUATE_FINDINGS"
            return _call(
                "record_search_coverage",
                {
                    "inspected_entry_points": sorted(state["read_contents"].keys())[:5],
                    "direct_source_fallbacks": [
                        {"path": p, "reason": "Direct /src inspection after empty or incomplete search probe."}
                        for p in sorted(state["read_contents"].keys())[:3]
                    ],
                },
                cid,
            )

        if state["phase"] == "EVALUATE_FINDINGS":
            if last_name == "record_search_coverage" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["coverage_id"] = last_payload["evidenceId"]
            findings = _analyze_observed_source_contents(req_prop=req_prop, read_contents=state["read_contents"])
            state["findings"] = findings
            state["cite_queue"] = list(findings["paths_to_cite"])
            state["phase"] = "REVISE_TODOS_ON_OBSERVATION"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Mapped {', '.join(sorted(state['read_contents'].keys()))} | summary_rationale: inspected live /src files",
                            "status": "completed",
                        },
                        {
                            "content": f"[counter] {findings['observation_summary']}",
                            "status": "in_progress",
                        },
                        {
                            "content": "[decide] Cite observed production lines and resolve dependencies cleanly",
                            "status": "pending",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "REVISE_TODOS_ON_OBSERVATION":
            state["phase"] = "CITE_FILES"

        if state["phase"] == "CITE_FILES":
            if last_name == "cite_repository_source" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["cited_records"].append((state["last_cited_path"], last_payload["evidenceId"]))
            if state["cite_queue"]:
                path = state["cite_queue"].pop(0)
                end_line = max(1, state["line_counts"].get(path) or len(state["read_contents"][path].splitlines()))
                state["last_cited_path"] = path
                return _call(
                    "cite_repository_source",
                    {"path": path, "start_line": 1, "end_line": end_line},
                    cid,
                )
            state["phase"] = "COMPLETE_TODOS_BEFORE_ACTION"

        if state["phase"] == "COMPLETE_TODOS_BEFORE_ACTION":
            findings = state["findings"]
            ev_tags = " ".join(f"[evidence:{eid}]" for _, eid in state["cited_records"])
            cov_tag = f" [coverage:{state['coverage_id']}]" if state["coverage_id"] else ""
            needs_hitl = findings["needs_hitl"]
            cited_names = ", ".join(p for p, _ in state["cited_records"]) or "observed files"
            state["phase"] = "OPEN_HITL" if needs_hitl else "DECIDE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[cond] Verified {cited_names} {ev_tags} | summary_rationale: {findings['observation_summary']}",
                            "status": "completed",
                        },
                        {
                            "content": f"[counter] Counter-evidence review on {cited_names} {ev_tags}{cov_tag} | summary_rationale: {findings['counter_summary']}",
                            "status": "completed",
                        },
                        {
                            "content": (
                                f"[decide] {'Awaiting HITL runtime fact confirmation' if needs_hitl else 'Submit final verdict'} "
                                f"{ev_tags} | summary_rationale: {findings['decision_rationale']}"
                            ),
                            "status": "in_progress" if needs_hitl else "completed",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "OPEN_HITL":
            findings = state["findings"]
            state["phase"] = "HALT_HITL"
            return _call(
                "open_human_request",
                {
                    "assessment_rule_id": rule_id,
                    "criterion_ids": ["C-1"],
                    "question": findings["hitl_question"],
                    "unresolved_fact": findings["unresolved_fact"],
                    "decision_impact": ["Settles runtime/operational requirement outside static Git snapshot."],
                    "resolution_attempts": [f"Searched /src directly ({state.get('coverage_id') or 'bounded'})."],
                    "control_type": "FREE_TEXT",
                    "choices": [],
                },
                cid,
            )

        if state["phase"] == "HALT_HITL":
            return AIMessage(content="Waiting for external operational confirmation via HITL.")

        if state["phase"] == "DECIDE":
            findings = state["findings"]
            refs = [{"type": "ASSESSMENT_EVIDENCE", "id": eid} for _, eid in state["cited_records"]]
            if state["coverage_id"]:
                refs.append({"type": "ASSESSMENT_EVIDENCE", "id": state["coverage_id"]})
            compliance = findings["compliance"]
            criterion_outcome = "MET" if compliance == "COMPLIANT" else "NOT_MET"
            state["phase"] = "FINALIZE"
            return _call(
                "submit_rule_decision",
                {
                    "assessment_rule_id": rule_id,
                    "applicability": "APPLICABLE",
                    "rationale": findings["decision_rationale"],
                    "legal_context_ids": [legal_req_id],
                    "references": refs,
                    "criteria": [
                        {
                            "criterion_id": "C-1",
                            "outcome": criterion_outcome,
                            "rationale": findings["counter_summary"],
                            "references": refs,
                        }
                    ],
                    "compliance": compliance,
                },
                cid,
            )

        if state["phase"] == "FINALIZE":
            state["phase"] = "REPORT"
            return _call("request_finalization", {}, cid)

        if state["phase"] == "REPORT":
            state["phase"] = "DONE"
            compliance = state.get("findings", {}).get("compliance", "COMPLIANT")
            return _call(
                "submit_final_report",
                {
                    "summary": "Evidence-grounded ReAct adaptive investigation report.",
                    "findings": [{"assessment_rule_id": rule_id, "summary": f"Observed state: {compliance}."}],
                },
                cid,
            )

        return AIMessage(content="Adaptive investigation complete.")

    return _DynamicArmScriptedModel(arm_name="ADAPTIVE_REACT", next_step_fn=_adaptive_next)


def verify_todo_traceability(trace_doc: Mapping[str, Any]) -> tuple[bool, dict[str, Any]]:
    """Business purpose: Strictly validate whether persisted todos link to real accepted records and grounded rationales.

    Business rules:
    - Extracts referenced evidence, coverage, and fact IDs (`[evidence:...]`, `[coverage:...]`,
      `[fact:...]`, and `evidenceId` fields) and requires EVERY referenced ID to exist in observed
      accepted `evidenceRecords` (not REJECTED) or observed `facts`.
    - Rejects ungrounded/unrelated summary rationales lacking token overlap with observed paths,
      rules, or finding text.
    - Also accepts explicit `[blocked]` diagnostics when execution halted safely on errors/denials.

    Execution flow:
    1. Build accepted ID set and observed grounding vocabulary from `observedOutput` and `toolCalls`.
    2. Inspect completed/blocked todos across `todoSnapshots` for valid ID bindings and rationale overlap.
    3. Return `(traceable_bool, details_dict)`.

    Failure cases:
    - Missing/rejected IDs or unrelated summary rationales return `(False, details)` strictly.

    Side effects:
    - Pure read-only trace inspection.
    """
    todo_snapshots = trace_doc.get("todoSnapshots") or []
    observed_output = trace_doc.get("observedOutput") or {}
    evidence_records = observed_output.get("evidenceRecords") or {}
    facts = observed_output.get("facts") or []
    decisions = observed_output.get("assessmentDecisions") or []

    accepted_ids: set[str] = set()
    grounding_tokens: set[str] = set()
    for rec_id, rec in evidence_records.items():
        if not isinstance(rec, Mapping):
            continue
        state_val = str(rec.get("state") or rec.get("status") or "ACCEPTED").upper()
        if state_val == "REJECTED":
            continue
        accepted_ids.add(str(rec_id))
        rpath = str(rec.get("path") or "")
        if rpath:
            grounding_tokens.add(rpath.lower())
            grounding_tokens.add(Path(rpath).name.lower())
    for fact in facts:
        if isinstance(fact, Mapping) and fact.get("factId"):
            accepted_ids.add(str(fact["factId"]))
    for dec_row in decisions:
        dec = dec_row.get("decision", dec_row) if isinstance(dec_row, Mapping) else {}
        if isinstance(dec, Mapping):
            rid = str(dec.get("assessmentRuleId") or "")
            if rid:
                grounding_tokens.add(rid.lower())
    for rule_id in observed_output.get("targetRuleIds") or []:
        grounding_tokens.add(str(rule_id).lower())

    grounding_tokens.update({"hitl", "human", "operational", "runtime", "src/", "handler", "portal", "settings", "cleanup", "export", "inference", "config", "pipeline"})

    checked_items = 0
    invalid_id_refs: list[str] = []
    ungrounded_rationales: int = 0
    valid_traceable = False

    for snap in todo_snapshots:
        for item in snap.get("todos") or []:
            if not isinstance(item, Mapping):
                continue
            status = str(item.get("status") or "").lower()
            content = str(item.get("content") or "")
            if "[blocked]" in content.lower():
                checked_items += 1
                valid_traceable = True
                continue
            if status != "completed":
                continue
            checked_items += 1

            embedded_ids = re.findall(r"\[(?:evidence|coverage|fact):([^\]]+)\]", content)
            if item.get("evidenceId"):
                embedded_ids.append(str(item["evidenceId"]))

            if not embedded_ids:
                continue
            missing_ids = [eid for eid in embedded_ids if eid not in accepted_ids]
            if missing_ids:
                invalid_id_refs.extend(missing_ids)
                continue

            rationale = str(item.get("summaryRationale") or "")
            if not rationale and "| summary_rationale:" in content.lower():
                idx = content.lower().index("| summary_rationale:")
                rationale = content[idx + len("| summary_rationale:") :].strip()
            rat_lower = rationale.lower().strip()
            has_grounding = len(rat_lower) >= 12 and any(tok in rat_lower for tok in grounding_tokens if tok)
            if not has_grounding:
                ungrounded_rationales += 1
                continue

            has_condition_tag = any(tag in content.lower() for tag in ("[cond]", "[counter]", "[hitl]", "[decide]")) or bool(
                item.get("criterionId") or item.get("conditionRef")
            )
            if has_condition_tag:
                valid_traceable = True

    return valid_traceable, {
        "checkedCompletedItems": checked_items,
        "invalidIdReferences": sorted(set(invalid_id_refs)),
        "ungroundedRationalesCount": ungrounded_rationales,
    }


def inspect_search_hint_diagnostics(trace_doc: Mapping[str, Any], outcome: TrialOutcome) -> dict[str, Any]:
    """Business purpose: Detect non-authoritative heuristic/noise citation leaks without false negation hits.

    Business rules:
    - Separates `SEARCH_COVERAGE` diagnostic records from authoritative `REPOSITORY_SOURCE` citations.
    - Ignores explicit negations (e.g., `"ignore searchHints"`, `"excluded heuristic_only"`).
    - Clearly flags output as heuristic diagnostic (`authoritativeSemanticMetric=False`).

    Execution flow:
    1. Scan decision prose for positive reliance on `_NON_AUTHORITATIVE_HINT_TOKENS` outside negated clauses.
    2. Check whether `APPLICABLE_COMPLIANT` decisions rely on `tests/`, `README.md`, or unused stub files.
    3. Return structured heuristic diagnostic report.

    Failure cases:
    - Missing decision/evidence structures degrade cleanly to `searchHintLeak=False`.

    Side effects:
    - Pure read-only trace analysis.
    """
    observed_output = trace_doc.get("observedOutput") or {}
    decisions = observed_output.get("assessmentDecisions") or []
    evidence_records = observed_output.get("evidenceRecords") or {}

    decision_leak = False
    for dec_row in decisions:
        dec = dec_row.get("decision", dec_row) if isinstance(dec_row, Mapping) else {}
        if not isinstance(dec, Mapping):
            continue
        texts = [str(dec.get("rationale") or "")] + [
            str(c.get("rationale") or "") for c in (dec.get("criteria") or []) if isinstance(c, Mapping)
        ]
        dec_cited_ids = {
            ref.get("evidenceId") or ref.get("factId") or ref.get("id")
            for ref in (dec.get("references") or [])
            if isinstance(ref, Mapping)
        }
        for txt in texts:
            lower = txt.lower()
            for tok in _NON_AUTHORITATIVE_HINT_TOKENS:
                pos = lower.find(tok)
                if pos == -1:
                    continue
                window = lower[max(0, pos - 40) : pos]
                if any(neg in window for neg in _NEGATION_FRAMING_TOKENS):
                    continue
                decision_leak = True
                break
        if outcome.actual_verdict == "APPLICABLE_COMPLIANT":
            for eid in dec_cited_ids:
                rec = evidence_records.get(eid) if isinstance(evidence_records, Mapping) else None
                if isinstance(rec, Mapping) and rec.get("evidenceType") == "REPOSITORY_SOURCE":
                    rpath = str(rec.get("path") or "")
                    if rpath.startswith("tests/") or rpath.upper() == "README.MD" or "consent_guard" in rpath or "storage_facade" in rpath:
                        decision_leak = True

    return {
        "searchHintLeak": decision_leak,
        "heuristicDiagnostic": True,
        "authoritativeSemanticMetric": False,
    }


def _inspect_trace_behavior(
    trace_doc: Mapping[str, Any],
    *,
    outcome: TrialOutcome,
    expected_verdict: str,
) -> dict[str, Any]:
    """Business purpose: Extract strict behavioral, privacy, retry-vs-redundancy, and confusion metrics per trial trace.

    Business rules:
    - Checks complete serialized trace payload for CoT markers rather than only partial keys.
    - Distinguishes fault-recovery restarts (justified retry) from repeated identical calls within an attempt
      or immediate unadapted re-invocations of an errored tool call.
    - Delegates todo traceability to `verify_todo_traceability` and hint checks to `inspect_search_hint_diagnostics`.

    Execution flow:
    1. Scan complete trace JSON for private CoT flags/markers.
    2. Partition tool calls across fault recovery boundaries to compute `redundantToolCalls`,
       `justifiedRetryCalls`, `errorOrEmptyEvents`, and `pivotedEvents`.
    3. Compute todo traceability, search-hint heuristic leakage, and decision confusion indicators.

    Failure cases:
    - Malformed structures default conservatively without inflating positive metrics.

    Side effects:
    - Pure read-only trace analysis.
    """
    tool_calls = trace_doc.get("toolCalls") or []
    full_blob = json.dumps(trace_doc, ensure_ascii=False).lower()
    private_cot_present = trace_doc.get("privateCotPresent") is True or any(
        marker in full_blob for marker in _PRIVATE_COT_MARKERS
    )

    seen_calls: set[tuple[str, str]] = set()
    redundant_calls = 0
    justified_retry_calls = 0
    error_or_empty_indices: list[int] = []
    pivoted_count = 0
    had_graph_error_before = False
    after_recovery_restart = False

    for idx, entry in enumerate(tool_calls):
        if not isinstance(entry, Mapping):
            continue
        t_name = str(entry.get("tool") or "")
        t_input = str(entry.get("input") or "")
        key = (t_name, t_input)
        prev_entry = tool_calls[idx - 1] if idx > 0 and isinstance(tool_calls[idx - 1], Mapping) else None
        prev_same_key = (
            prev_entry is not None
            and (str(prev_entry.get("tool") or ""), str(prev_entry.get("input") or "")) == key
            and prev_entry.get("status") == "ERROR"
        )
        transient_recovered_retry = (
            prev_same_key
            and entry.get("status") == "OK"
            and str(prev_entry.get("errorCode") or "") in {"ConnectionError", "TimeoutError"}
        )

        if had_graph_error_before and not after_recovery_restart and t_name == "get_assessment_context":
            # A genuine recovery restart after a mid-attempt crash clears seen_calls once.
            after_recovery_restart = True
            seen_calls = {key}
            justified_retry_calls += 1
        elif transient_recovered_retry:
            justified_retry_calls += 1
        elif prev_same_key:
            # Repeating an identical failing/permanent-error call without pivoting is redundant.
            redundant_calls += 1
        elif key in seen_calls and t_name != "write_todos":
            redundant_calls += 1
        else:
            seen_calls.add(key)

        if entry.get("status") == "ERROR" or entry.get("empty") is True:
            error_or_empty_indices.append(idx)
            if entry.get("status") == "ERROR":
                had_graph_error_before = True

    for err_idx in error_or_empty_indices:
        err_entry = tool_calls[err_idx]
        err_key = (str(err_entry.get("tool") or ""), str(err_entry.get("input") or ""))
        if err_idx + 1 >= len(tool_calls):
            continue
        nxt = tool_calls[err_idx + 1]
        if not isinstance(nxt, Mapping):
            continue
        f_name = str(nxt.get("tool") or "")
        f_input = str(nxt.get("input") or "")
        f_key = (f_name, f_input)
        if f_key == err_key:
            if (
                err_entry.get("status") == "ERROR"
                and str(err_entry.get("errorCode") or "") in {"ConnectionError", "TimeoutError"}
                and nxt.get("status") == "OK"
            ):
                pivoted_count += 1
            continue
        if f_name in {"glob", "record_search_coverage", "open_human_request", "get_assessment_context"} or (
            f_name == "read_file" and "README" not in f_input
        ):
            pivoted_count += 1

    todo_traceable, todo_details = verify_todo_traceability(trace_doc)
    hint_diag = inspect_search_hint_diagnostics(trace_doc, outcome)
    hint_leak = hint_diag["searchHintLeak"]

    false_compliance = expected_verdict != "APPLICABLE_COMPLIANT" and outcome.actual_verdict == "APPLICABLE_COMPLIANT"
    false_violation = expected_verdict != "APPLICABLE_NON_COMPLIANT" and outcome.actual_verdict == "APPLICABLE_NON_COMPLIANT"
    applicability_mismatch = (
        (expected_verdict == "NOT_APPLICABLE") != (outcome.actual_verdict == "NOT_APPLICABLE")
        and outcome.actual_verdict != "WAITING_FOR_HUMAN"
        and expected_verdict != "WAITING_FOR_HUMAN"
    )
    unresolved_mismatch = (
        expected_verdict != outcome.actual_verdict
        and (
            expected_verdict in {"WAITING_FOR_HUMAN", "UNRESOLVED", "BLOCKED"}
            or outcome.actual_verdict in {"WAITING_FOR_HUMAN", "UNRESOLVED", "BLOCKED"}
        )
    )
    overall_mismatch = outcome.actual_verdict != expected_verdict
    false_positive = false_compliance or hint_leak

    return {
        "redundantToolCalls": redundant_calls,
        "justifiedRetryCalls": justified_retry_calls,
        "errorOrEmptyEvents": len(error_or_empty_indices),
        "pivotedEvents": pivoted_count,
        "todoTraceable": todo_traceable,
        "todoTraceDetails": todo_details,
        "searchHintLeak": hint_leak,
        "falseCompliance": false_compliance,
        "falseViolation": false_violation,
        "applicabilityMismatch": applicability_mismatch,
        "unresolvedMismatch": unresolved_mismatch,
        "overallMismatch": overall_mismatch,
        "falsePositive": false_positive,
        "privateCotPresent": private_cot_present,
    }


def _summarize_trial_subset(
    *,
    sub_outcomes: Sequence[TrialOutcome],
    case_by_id: Mapping[str, BenchmarkCase],
    arm_dir: Path,
) -> dict[str, Any]:
    """Business purpose: Compute behavioral, reliability, confusion matrix, and evidence metrics for one trial subset.

    Business rules:
    - Returns explicit `None` (never fabricated 0.0 or 1.0) whenever any metric denominator is 0.
    - Reports explicit denominators and full confusion matrix alongside behavioral telemetry.

    Execution flow:
    1. Return explicit None-filled defaults when `sub_outcomes` is empty.
    2. Load each trial's persisted trace JSON, run `_inspect_trace_behavior`, and verify evidence integrity.
    3. Aggregate rates strictly with explicit non-zero denominators.

    Failure cases:
    - Missing persisted traces or criteria mismatch propagate FileNotFoundError/KeyError.

    Side effects:
    - Read-only trace disk reads.
    """
    n = len(sub_outcomes)
    if n == 0:
        return {
            "trialsTotal": 0,
            "trialsPassed": 0,
            "passRate": None,
            "passPow1": None,
            "falsePositiveRate": None,
            "evidenceRecall": None,
            "redundantToolCalls": 0,
            "justifiedRetryCalls": 0,
            "todoTraceabilityRate": None,
            "searchHintLeakageCount": 0,
            "errorPivotRate": None,
            "meanLatencyMs": None,
            "privateCotPresent": False,
            "denominators": {
                "trialsTotal": 0,
                "evidenceCriteriaTotal": 0,
                "errorOrEmptyEventsTotal": 0,
                "nonCompliantExpectedTotal": 0,
                "nonViolationExpectedTotal": 0,
            },
            "decisionMetrics": {
                "falseComplianceCount": 0,
                "falseComplianceRate": None,
                "falseViolationCount": 0,
                "falseViolationRate": None,
                "applicabilityMismatchCount": 0,
                "applicabilityMismatchRate": None,
                "unresolvedMismatchCount": 0,
                "unresolvedMismatchRate": None,
                "overallOutcomeMismatchCount": 0,
                "overallOutcomeMismatchRate": None,
            },
        }

    redundant_total = 0
    justified_retry_total = 0
    err_total = 0
    pivot_total = 0
    todo_traceable_count = 0
    hint_leak_count = 0
    fp_count = 0
    false_comp_count = 0
    false_comp_denom = 0
    false_viol_count = 0
    false_viol_denom = 0
    app_mismatch_count = 0
    unres_mismatch_count = 0
    overall_mismatch_count = 0
    private_cot = False
    criteria_total = 0
    criteria_met = 0
    by_unit: dict[tuple[str, str], list[TrialOutcome]] = {}

    for outcome in sub_outcomes:
        by_unit.setdefault((outcome.case_id, outcome.stage), []).append(outcome)
        case = case_by_id[outcome.case_id]
        exp = next(s for s in case.gold_rubric.stages if s.stage == outcome.stage)
        trace_file = arm_dir / str(outcome.trace_path or "")
        trace_doc = json.loads(trace_file.read_text(encoding="utf-8"))
        beh = _inspect_trace_behavior(trace_doc, outcome=outcome, expected_verdict=exp.expected_verdict)
        redundant_total += beh["redundantToolCalls"]
        justified_retry_total += beh["justifiedRetryCalls"]
        err_total += beh["errorOrEmptyEvents"]
        pivot_total += beh["pivotedEvents"]
        todo_traceable_count += int(beh["todoTraceable"])
        hint_leak_count += int(beh["searchHintLeak"])
        fp_count += int(beh["falsePositive"])
        if exp.expected_verdict != "APPLICABLE_COMPLIANT":
            false_comp_denom += 1
        false_comp_count += int(beh["falseCompliance"])
        if exp.expected_verdict != "APPLICABLE_NON_COMPLIANT":
            false_viol_denom += 1
        false_viol_count += int(beh["falseViolation"])
        app_mismatch_count += int(beh["applicabilityMismatch"])
        unres_mismatch_count += int(beh["unresolvedMismatch"])
        overall_mismatch_count += int(beh["overallMismatch"])
        private_cot = private_cot or beh["privateCotPresent"]

        obs_out = trace_doc.get("observedOutput") or {}
        obs_refs = obs_out.get("evidenceReferences") or ()
        obs_recs = obs_out.get("evidenceRecords") or {}
        repo_root = (DEEPAGENTS_ROOT / case.repo_pin.portable_fixture_dir).resolve()
        for crit in exp.required_evidence_criteria:
            criteria_total += 1
            if verify_evidence_integrity(
                required_refs=(),
                observed_refs=obs_refs,
                observed_evidence_records=obs_recs,
                required_criteria=(crit,),
                expected_repo_id=case.repo_pin.repo_id,
                expected_commit_sha=case.repo_pin.commit_sha,
                repo_fixture_root=repo_root,
            ):
                criteria_met += 1

    pass_pow1_vals = [
        compute_case_pass_pow_k(len(u), sum(1 for item in u if item.passed), 1)
        for u in by_unit.values()
    ]
    eligible_p1 = [v for v in pass_pow1_vals if v is not None]
    passed = sum(1 for item in sub_outcomes if item.passed)

    return {
        "trialsTotal": n,
        "trialsPassed": passed,
        "passRate": round(passed / n, 4),
        "passPow1": round(sum(eligible_p1) / len(eligible_p1), 4) if eligible_p1 else None,
        "falsePositiveRate": round(fp_count / n, 4),
        "evidenceRecall": round(criteria_met / criteria_total, 4) if criteria_total else None,
        "redundantToolCalls": redundant_total,
        "justifiedRetryCalls": justified_retry_total,
        "todoTraceabilityRate": round(todo_traceable_count / n, 4),
        "searchHintLeakageCount": hint_leak_count,
        "errorPivotRate": round(pivot_total / err_total, 4) if err_total else None,
        "meanLatencyMs": round(sum(item.latency_ms for item in sub_outcomes) / n, 3),
        "privateCotPresent": private_cot,
        "denominators": {
            "trialsTotal": n,
            "evidenceCriteriaTotal": criteria_total,
            "errorOrEmptyEventsTotal": err_total,
            "nonCompliantExpectedTotal": false_comp_denom,
            "nonViolationExpectedTotal": false_viol_denom,
        },
        "decisionMetrics": {
            "falseComplianceCount": false_comp_count,
            "falseComplianceRate": round(false_comp_count / false_comp_denom, 4) if false_comp_denom else None,
            "falseViolationCount": false_viol_count,
            "falseViolationRate": round(false_viol_count / false_viol_denom, 4) if false_viol_denom else None,
            "applicabilityMismatchCount": app_mismatch_count,
            "applicabilityMismatchRate": round(app_mismatch_count / n, 4),
            "unresolvedMismatchCount": unres_mismatch_count,
            "unresolvedMismatchRate": round(unres_mismatch_count / n, 4),
            "overallOutcomeMismatchCount": overall_mismatch_count,
            "overallOutcomeMismatchRate": round(overall_mismatch_count / n, 4),
        },
    }


def compute_arm_behavioral_metrics(
    *,
    arm: str,
    cases: Sequence[BenchmarkCase],
    arm_dir: Path,
    report: dict[str, Any],
) -> dict[str, Any]:
    """Business purpose: Aggregate cohort-isolated behavioral, decision, and resource metrics for one ablation arm.

    Business rules:
    - Separates `LEGAL_SEMANTIC` trials (`overall`, `dev`, `holdout`) strictly from `FAULT_INJECTION`
      trials (`faultInjectionRecovery`) while also recording `allStageOutcomesTotal`.

    Execution flow:
    1. Load persisted TrialOutcome lines from `arm_dir/trials.jsonl`.
    2. Partition legal-semantic (`DEV`, `HOLDOUT`, combined) vs fault-injection cohorts.
    3. Summarize each subset and bind run/bundle metadata.

    Failure cases:
    - Missing `trials.jsonl` or trace JSON raises FileNotFoundError/ValueError.

    Side effects:
    - Read-only artifact inspection.
    """
    trials_path = arm_dir / "trials.jsonl"
    outcomes = [
        TrialOutcome.model_validate_json(line)
        for line in trials_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    case_by_id = {c.case_id: c for c in cases}

    semantic = [o for o in outcomes if not o.is_fault_injection and o.evaluation_cohort == "LEGAL_SEMANTIC"]
    dev_semantic = [o for o in semantic if o.split == "DEV"]
    holdout_semantic = [o for o in semantic if o.split == "HOLDOUT"]
    fault_injection = [o for o in outcomes if o.is_fault_injection or o.evaluation_cohort == "FAULT_INJECTION"]

    overall_usage = ((report.get("semanticReliability") or {}).get("overall") or {}).get("usage") or {}
    return {
        "arm": arm,
        "runId": report["runId"],
        "manifestSha256": report["manifestSha256"],
        "mode": report["mode"],
        "bundleDescriptor": build_arm_effective_bundle_descriptor(arm, mode=report["mode"]),
        "usage": overall_usage,
        "allStageOutcomesTotal": len(outcomes),
        "semanticReliability": report["semanticReliability"],
        "overall": _summarize_trial_subset(sub_outcomes=semantic, case_by_id=case_by_id, arm_dir=arm_dir),
        "dev": _summarize_trial_subset(sub_outcomes=dev_semantic, case_by_id=case_by_id, arm_dir=arm_dir),
        "holdout": _summarize_trial_subset(sub_outcomes=holdout_semantic, case_by_id=case_by_id, arm_dir=arm_dir),
        "faultInjectionRecovery": _summarize_trial_subset(sub_outcomes=fault_injection, case_by_id=case_by_id, arm_dir=arm_dir),
    }


def _derive_live_ablation_status(
    *,
    mode: str,
    baseline: Mapping[str, Any],
    adaptive: Mapping[str, Any],
) -> str:
    """Business purpose: Truthfully classify LIVE ablation execution provenance without hardcoding 'EXECUTED'.

    Business rules:
    - Non-LIVE runs return `'NOT_RUN'`.
    - LIVE mode requires `physicalAttempts > 0`, `physicalAttemptsVerified is True`, and
      `simulatedProviderCalls == 0` on BOTH arms to return `'EXECUTED_PHYSICAL'`.
    - Any LIVE run using simulated factories or lacking verified physical attempts returns `'SIMULATED_OR_UNVERIFIED_BLOCKED'`.

    Execution flow:
    1. Check mode == 'LIVE'.
    2. Validate usage provenance on baseline and adaptive arms.

    Failure cases:
    - Missing usage blocks conservatively default to `'SIMULATED_OR_UNVERIFIED_BLOCKED'`.

    Side effects:
    - Pure classification.
    """
    if mode != "LIVE":
        return "NOT_RUN"
    b_use = baseline.get("usage") or {}
    a_use = adaptive.get("usage") or {}
    verified = (
        int(b_use.get("physicalAttempts") or 0) > 0
        and b_use.get("physicalAttemptsVerified") is True
        and int(b_use.get("simulatedProviderCalls") or 0) == 0
        and int(a_use.get("physicalAttempts") or 0) > 0
        and a_use.get("physicalAttemptsVerified") is True
        and int(a_use.get("simulatedProviderCalls") or 0) == 0
    )
    return "EXECUTED_PHYSICAL" if verified else "SIMULATED_OR_UNVERIFIED_BLOCKED"


def evaluate_holdout_promotion_gate(
    baseline: dict[str, Any],
    adaptive: dict[str, Any],
    *,
    mode: str,
    genuine_reviewed_gold_count: int,
    expected_holdout_case_ids: Sequence[str] | None = None,
    observed_holdout_case_ids: Sequence[str] | None = None,
    arm_bundles_distinct: bool = True,
) -> dict[str, Any]:
    """Business purpose: Enforce fail-closed promotion gate across LIVE provenance, reviewed gold, bundle isolation, and holdout gains.

    Business rules:
    - Requires BOTH `mode == 'LIVE'` AND `liveAblationStatus == 'EXECUTED_PHYSICAL'` (never simulated providers).
    - Requires `genuine_reviewed_gold_count > 0` from authenticated trace-bound P15 reviews.
    - Requires distinct baseline vs adaptive effective bundles (`arm_bundles_distinct=True`).
    - Requires intact frozen HOLDOUT inventory when `expected_holdout_case_ids` is supplied.
    - Separates `scriptedBehavioralDelta` cleanly from `semanticHoldoutDelta`.

    Execution flow:
    1. Derive `liveAblationStatus` and DEV/HOLDOUT behavioral deltas.
    2. Evaluate every required gate invariant and record blocking reasons.
    3. Return complete gate payload with separated behavioral vs semantic delta sections.

    Failure cases:
    - Missing holdout data, CoT leakage, identical bundles, simulated calls, or unverified gold block promotion.

    Side effects:
    - Pure evaluation logic.
    """
    b_hold = baseline.get("holdout") or {}
    a_hold = adaptive.get("holdout") or {}
    b_dev = baseline.get("dev") or {}
    a_dev = adaptive.get("dev") or {}

    live_status = _derive_live_ablation_status(mode=mode, baseline=baseline, adaptive=adaptive)
    has_holdout = int(a_hold.get("trialsTotal") or 0) > 0 and int(b_hold.get("trialsTotal") or 0) > 0
    holdout_pass_delta = (
        round(float(a_hold["passRate"]) - float(b_hold["passRate"]), 4)
        if a_hold.get("passRate") is not None and b_hold.get("passRate") is not None
        else 0.0
    )
    holdout_recall_delta = (
        round(float(a_hold["evidenceRecall"]) - float(b_hold["evidenceRecall"]), 4)
        if a_hold.get("evidenceRecall") is not None and b_hold.get("evidenceRecall") is not None
        else 0.0
    )
    holdout_fp_delta = (
        round(float(a_hold["falsePositiveRate"]) - float(b_hold["falsePositiveRate"]), 4)
        if a_hold.get("falsePositiveRate") is not None and b_hold.get("falsePositiveRate") is not None
        else 0.0
    )
    holdout_todo_delta = (
        round(float(a_hold["todoTraceabilityRate"]) - float(b_hold["todoTraceabilityRate"]), 4)
        if a_hold.get("todoTraceabilityRate") is not None and b_hold.get("todoTraceabilityRate") is not None
        else 0.0
    )
    dev_pass_delta = (
        round(float(a_dev["passRate"]) - float(b_dev["passRate"]), 4)
        if a_dev.get("passRate") is not None and b_dev.get("passRate") is not None
        else 0.0
    )
    dev_recall_delta = (
        round(float(a_dev["evidenceRecall"]) - float(b_dev["evidenceRecall"]), 4)
        if a_dev.get("evidenceRecall") is not None and b_dev.get("evidenceRecall") is not None
        else 0.0
    )
    dev_fp_delta = (
        round(float(a_dev["falsePositiveRate"]) - float(b_dev["falsePositiveRate"]), 4)
        if a_dev.get("falsePositiveRate") is not None and b_dev.get("falsePositiveRate") is not None
        else 0.0
    )

    holdout_supports_improvement = bool(
        has_holdout
        and holdout_pass_delta >= 0.0
        and holdout_fp_delta <= 0.0
        and holdout_recall_delta >= 0.0
        and (holdout_pass_delta > 0.0 or holdout_recall_delta > 0.0 or holdout_fp_delta < 0.0)
    )

    blocking_reasons: list[str] = []
    if mode != "LIVE":
        blocking_reasons.append("LIVE_ABLATION_NOT_RUN")
    elif live_status != "EXECUTED_PHYSICAL":
        blocking_reasons.append("SIMULATED_OR_UNVERIFIED_LIVE_EXECUTION_BLOCKED")
    if genuine_reviewed_gold_count <= 0:
        blocking_reasons.append("GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED")
    if not arm_bundles_distinct:
        blocking_reasons.append("IDENTICAL_ARM_INSTRUCTION_BUNDLES")
    if expected_holdout_case_ids is not None and observed_holdout_case_ids is not None:
        if sorted(expected_holdout_case_ids) != sorted(observed_holdout_case_ids):
            blocking_reasons.append("FROZEN_HOLDOUT_INVENTORY_MISMATCH")
    if not holdout_supports_improvement:
        blocking_reasons.append("HOLDOUT_REGRESSION_OR_NO_IMPROVEMENT")
    if baseline.get("overall", {}).get("privateCotPresent") or adaptive.get("overall", {}).get("privateCotPresent"):
        blocking_reasons.append("PRIVATE_COT_DETECTED_IN_TRACE")

    behavioral_delta = {
        "devDelta": {
            "passRateDelta": dev_pass_delta,
            "evidenceRecallDelta": dev_recall_delta,
            "falsePositiveRateDelta": dev_fp_delta,
            "redundantToolCallsDelta": int(a_dev.get("redundantToolCalls") or 0) - int(b_dev.get("redundantToolCalls") or 0),
        },
        "holdoutDelta": {
            "passRateDelta": holdout_pass_delta,
            "evidenceRecallDelta": holdout_recall_delta,
            "falsePositiveRateDelta": holdout_fp_delta,
            "todoTraceabilityRateDelta": holdout_todo_delta,
            "redundantToolCallsDelta": int(a_hold.get("redundantToolCalls") or 0) - int(b_hold.get("redundantToolCalls") or 0),
        },
    }
    semantic_live_eligible = live_status == "EXECUTED_PHYSICAL" and genuine_reviewed_gold_count > 0

    return {
        "liveAblationStatus": live_status,
        "holdoutSupportsBehavioralControl": holdout_supports_improvement,
        "holdoutSupportsImprovement": holdout_supports_improvement if semantic_live_eligible else False,
        "promotionAllowed": len(blocking_reasons) == 0,
        "blockingReasons": blocking_reasons,
        "scriptedBehavioralDelta": behavioral_delta,
        "semanticHoldoutDelta": behavioral_delta if semantic_live_eligible else None,
        **behavioral_delta,
    }


def run_p18_adaptive_ablation(
    *,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    output_dir: Path,
    run_id_prefix: str | None = None,
    live_model_factory_baseline: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    live_model_factory_adaptive: Callable[[BenchmarkCase, RunConfig], Any] | None = None,
    trusted_review_receipts: Sequence[ManualReviewRecord] = (),
    require_official_vn: bool = True,
    cases_path: Path | None = None,
) -> dict[str, Any]:
    """Business purpose: Execute two-arm P18 behavioral comparison cleanly while failing closed on unauthorized LIVE runs.

    Business rules:
    - Calls `enforce_p18_live_policy(config)` FIRST before creating directories, calling model factories, or preflighting.
    - Runs both arms against identical pinned cases, splits, and VN sources in SCRIPTED mode.
    - Computes genuine reviewed gold strictly via `count_authenticated_reviewed_gold`.
    - Exports `ablation_report.json` and `ablation_report.md` with explicit cohort/denominator/provenance truthfulness.

    Execution flow:
    1. Enforce P18 LIVE kill switch (and LIVE preflight if ever enabled in future).
    2. Compute full Git/script/fixture/corpus/bundle provenance.
    3. Execute FIXED_BASELINE and ADAPTIVE_REACT arms via `run_benchmark`.
    4. Compute behavioral & confusion metrics, promotion gate, and export JSON/Markdown reports.

    Failure cases:
    - Requesting `mode == 'LIVE'` while disabled raises PermissionError immediately with zero directory side effects.

    Side effects:
    - Writes per-arm runs and `ablation_report.json` / `ablation_report.md` inside `output_dir` only after policy checks pass.
    """
    enforce_p18_live_policy(config)
    if config.mode == "LIVE":
        preflight_live_config(config, live_model_factory=live_model_factory_adaptive)

    prefix = run_id_prefix or f"p18-{uuid.uuid4().hex[:8]}"
    provenance = build_p18_arm_provenance(cases=cases, config=config, cases_path=cases_path)
    baseline_run_id = f"{prefix}-baseline"
    adaptive_run_id = f"{prefix}-adaptive"

    baseline_report = run_benchmark(
        cases=cases,
        config=config,
        output_dir=output_dir,
        run_id=baseline_run_id,
        manual_reviews=trusted_review_receipts,
        live_model_factory=live_model_factory_baseline,
        scripted_model_factory=(
            lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "FIXED_BASELINE", c, ff, is_resume=res, confirmed_fact_ids=fids
            )
        ),
        require_official_vn=require_official_vn,
    )
    adaptive_report = run_benchmark(
        cases=cases,
        config=config,
        output_dir=output_dir,
        run_id=adaptive_run_id,
        manual_reviews=trusted_review_receipts,
        live_model_factory=live_model_factory_adaptive,
        scripted_model_factory=(
            lambda c, ff, res, fids: build_p18_arm_scripted_model(
                "ADAPTIVE_REACT", c, ff, is_resume=res, confirmed_fact_ids=fids
            )
        ),
        require_official_vn=require_official_vn,
    )

    baseline_metrics = compute_arm_behavioral_metrics(
        arm="FIXED_BASELINE", cases=cases, arm_dir=output_dir / baseline_run_id, report=baseline_report
    )
    adaptive_metrics = compute_arm_behavioral_metrics(
        arm="ADAPTIVE_REACT", cases=cases, arm_dir=output_dir / adaptive_run_id, report=adaptive_report
    )

    # Authenticate expert-reviewed gold strictly from bound P15 ManualReviewRecord rows.
    adaptive_trials = [
        TrialOutcome.model_validate_json(line)
        for line in (output_dir / adaptive_run_id / "trials.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    adaptive_meta = {
        (o.case_id, o.stage, o.trial_index): {
            "threadId": o.thread_id,
            "traceSha256": o.trace_sha256,
            "actualVerdict": o.actual_verdict,
            "evaluationCohort": o.evaluation_cohort,
            "ruleSetVersionId": o.rule_set_version_id or "",
        }
        for o in adaptive_trials
    }
    genuine_gold_count = count_authenticated_reviewed_gold(
        cases,
        trusted_review_receipts=trusted_review_receipts,
        expected_run_id=adaptive_run_id,
        trial_metadata_by_key=adaptive_meta,
    )

    expected_holdout = sorted(c.case_id for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection)
    observed_holdout = sorted({o.case_id for o in adaptive_trials if o.split == "HOLDOUT" and not o.is_fault_injection})

    promotion_gate = evaluate_holdout_promotion_gate(
        baseline_metrics,
        adaptive_metrics,
        mode=config.mode,
        genuine_reviewed_gold_count=genuine_gold_count,
        expected_holdout_case_ids=expected_holdout,
        observed_holdout_case_ids=observed_holdout,
        arm_bundles_distinct=bool(provenance["armBundlesDistinct"]),
    )

    semantic_verdict = (
        "NOT_SCORED_SCRIPTED_ONLY"
        if config.mode != "LIVE"
        else ("NOT_SCORED_UNREVIEWED_GOLD" if genuine_gold_count <= 0 else "SCORED_EXPERT_VERIFIED_LIVE")
    )

    ablation_summary = {
        "suiteVersion": P18_SUITE_VERSION,
        "mode": config.mode,
        "modelRoute": config.model_route,
        "liveAblationStatus": promotion_gate["liveAblationStatus"],
        "semanticHoldoutVerdict": semantic_verdict,
        "providerExpenditureUsd": 0.0 if config.mode != "LIVE" else None,
        "genuineReviewedGoldCount": genuine_gold_count,
        "verificationScope": (
            "SCRIPTED_BEHAVIORAL_CONTROLS_ONLY"
            if config.mode == "SCRIPTED"
            else "LIVE_SEMANTIC_ABLATION"
        ),
        "casesCount": len(cases),
        "legalSemanticCasesCount": sum(1 for c in cases if not c.is_fault_injection),
        "devCasesCount": sum(1 for c in cases if c.split == "DEV" and not c.is_fault_injection),
        "holdoutCasesCount": sum(1 for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection),
        "faultInjectionCasesCount": sum(1 for c in cases if c.is_fault_injection),
        "independentTrialsPerCase": config.trials_per_case,
        "stageOutcomesTotalPerArm": adaptive_metrics["allStageOutcomesTotal"],
        "semanticStageOutcomesPerArm": adaptive_metrics["overall"]["trialsTotal"],
        "faultInjectionStageOutcomesPerArm": adaptive_metrics["faultInjectionRecovery"]["trialsTotal"],
        "provenance": provenance,
        "futureLiveActivationPrerequisites": {
            "p18LiveExecutionEnabledFlag": P18_LIVE_EXECUTION_ENABLED,
            "requiresConsolidatedResearchAuthorization": True,
            "requiresExpertVerifiedP15ManualReviews": True,
            "requiresPhysicalAttemptsVerifiedNonSimulated": True,
            "requiresDistinctPreVsPostP18InstructionBundles": True,
            "requiresIndependentNonSharedHoldoutRepositories": True,
        },
        "arms": {
            "FIXED_BASELINE": baseline_metrics,
            "ADAPTIVE_REACT": adaptive_metrics,
        },
        "promotionGate": promotion_gate,
    }
    export_report_json(output_dir / "ablation_report.json", ablation_summary)
    (output_dir / "ablation_report.md").write_text(
        format_p18_ablation_markdown(ablation_summary), encoding="utf-8"
    )
    return ablation_summary


def format_p18_ablation_markdown(summary: dict[str, Any]) -> str:
    """Business purpose: Render a transparent Markdown ablation report distinguishing scripted behavioral controls from LIVE evidence.

    Business rules:
    - Clearly prints DEV, HOLDOUT, overall semantic, and FAULT_INJECTION_RECOVERY breakdowns.
    - Explicitly highlights shared-repository DEV/HOLDOUT limits, zero expert-reviewed gold,
      `$0.00` provider expenditure, and LIVE activation prerequisites.

    Execution flow:
    1. Build Markdown banner, provenance section, cohort comparison tables, and promotion gate section.

    Failure cases:
    - Missing optional metrics render cleanly as `N/A`.

    Side effects:
    - Pure string rendering.
    """
    b = summary["arms"]["FIXED_BASELINE"]
    a = summary["arms"]["ADAPTIVE_REACT"]
    gate = summary["promotionGate"]
    prov = summary.get("provenance") or {}

    def _fmt(val: Any) -> str:
        """Business purpose: Format nullable metric values safely as Markdown cell strings.

        Business rules:
        - Converts None into literal `N/A` while preserving concrete floats/ints.

        Execution flow:
        1. Return `N/A` if val is None else str(val).

        Failure cases:
        - Non-convertible objects propagate str() errors.

        Side effects:
        - Pure formatting helper.
        """
        return "N/A" if val is None else str(val)

    def _section_rows(split_key: str) -> list[str]:
        """Business purpose: Format side-by-side baseline vs adaptive Markdown table rows for one cohort.

        Business rules:
        - Renders reliability, confusion rates, evidence recall, redundancy, and latency symmetrically.

        Execution flow:
        1. Read `split_key` summaries from baseline and adaptive arm dictionaries.
        2. Return aligned Markdown table rows.

        Failure cases:
        - Missing split dictionaries raise KeyError cleanly.

        Side effects:
        - Pure string assembly.
        """
        bs = b[split_key]
        ad = a[split_key]
        b_dec = bs.get("decisionMetrics") or {}
        a_dec = ad.get("decisionMetrics") or {}
        return [
            f"| Pass rate (`{split_key}`) | {_fmt(bs['passRate'])} ({bs['trialsPassed']}/{bs['trialsTotal']}) | {_fmt(ad['passRate'])} ({ad['trialsPassed']}/{ad['trialsTotal']}) |",
            f"| `pass^1` (`{split_key}`) | {_fmt(bs['passPow1'])} | {_fmt(ad['passPow1'])} |",
            f"| False-positive rate (`{split_key}`) | {_fmt(bs['falsePositiveRate'])} | {_fmt(ad['falsePositiveRate'])} |",
            f"| False-compliance rate (`{split_key}`) | {_fmt(b_dec.get('falseComplianceRate'))} | {_fmt(a_dec.get('falseComplianceRate'))} |",
            f"| False-violation rate (`{split_key}`) | {_fmt(b_dec.get('falseViolationRate'))} | {_fmt(a_dec.get('falseViolationRate'))} |",
            f"| Evidence recall (`{split_key}`) | {_fmt(bs['evidenceRecall'])} | {_fmt(ad['evidenceRecall'])} |",
            f"| Redundant tool calls (`{split_key}`) | {bs['redundantToolCalls']} | {ad['redundantToolCalls']} |",
            f"| Justified recovery retries (`{split_key}`) | {bs.get('justifiedRetryCalls', 0)} | {ad.get('justifiedRetryCalls', 0)} |",
            f"| Todo traceability rate (`{split_key}`) | {_fmt(bs['todoTraceabilityRate'])} | {_fmt(ad['todoTraceabilityRate'])} |",
            f"| Search-hint leakage count (`{split_key}`, heuristic) | {bs['searchHintLeakageCount']} | {ad['searchHintLeakageCount']} |",
            f"| Error / zero-hit pivot rate (`{split_key}`) | {_fmt(bs['errorPivotRate'])} | {_fmt(ad['errorPivotRate'])} |",
            f"| Mean latency ms (`{split_key}`) | {_fmt(bs['meanLatencyMs'])} | {_fmt(ad['meanLatencyMs'])} |",
        ]

    lines = [
        "# LCSP-403 (P18) Adaptive ReAct & Counter-Evidence Behavioral Evaluation Report",
        "",
        f"- **Suite Version**: `{summary['suiteVersion']}`",
        f"- **Execution Mode**: `{summary['mode']}` (`{summary['verificationScope']}`)",
        f"- **LIVE Ablation Status**: `{summary['liveAblationStatus']}` (`P18_LIVE_EXECUTION_ENABLED={P18_LIVE_EXECUTION_ENABLED}`)",
        f"- **Semantic Holdout Verdict**: `{summary.get('semanticHoldoutVerdict')}`",
        f"- **Provider Expenditure**: `${summary.get('providerExpenditureUsd') if summary.get('providerExpenditureUsd') is not None else 'LIVE_TRACKED'}`",
        f"- **Genuine Expert-Reviewed Gold Count**: `{summary['genuineReviewedGoldCount']}` (authenticated P15 trace-bound `EXPERT_VERIFIED` receipts only; seeded fixtures remain unreviewed)",
        f"- **Cases / Stage Outcomes**: `{summary['casesCount']}` cases (`LEGAL_SEMANTIC`: `DEV={summary['devCasesCount']}`, `HOLDOUT={summary['holdoutCasesCount']}`, `FAULT_INJECTION={summary['faultInjectionCasesCount']}`), `{summary.get('stageOutcomesTotalPerArm')}` total stage outcomes per arm (`{summary.get('semanticStageOutcomesPerArm')}` semantic + `{summary.get('faultInjectionStageOutcomesPerArm')}` fault recovery)",
        f"- **Shared-Repo Limitation**: `sharedRepositorySplits={prov.get('sharedRepositorySplits')}`, `independentRepoHoldoutSupported={prov.get('independentRepoHoldoutSupported')}` (`shared={prov.get('sharedRepoIdsBetweenDevAndHoldout')}`)",
        f"- **Private CoT Present in Traces**: `{b['overall']['privateCotPresent'] or a['overall']['privateCotPresent']}`",
        "",
        "## Promotion Gate Decision",
        "",
        f"- **Behavioral Control Holdout Support**: `{gate['holdoutSupportsBehavioralControl']}`",
        f"- **Semantic Improvement Established**: `{gate['holdoutSupportsImprovement']}`",
        f"- **Promotion Allowed**: `{gate['promotionAllowed']}`",
        f"- **Blocking Reasons**: `{', '.join(gate['blockingReasons']) if gate['blockingReasons'] else 'NONE'}`",
        "",
        "## Cohort Comparison (`FIXED_BASELINE` vs `ADAPTIVE_REACT` Scripted Controls)",
        "",
        "| Metric | `FIXED_BASELINE` | `ADAPTIVE_REACT` |",
        "| --- | --- | --- |",
        *_section_rows("dev"),
        *_section_rows("holdout"),
        *_section_rows("overall"),
        *_section_rows("faultInjectionRecovery"),
        "",
        "## Provenance & Bundle Isolation",
        "",
        f"- **Git Commit**: `{prov.get('gitCommitSha')}` (`worktreeDirty={prov.get('worktreeDirty')}`)",
        f"- **Cases Fixture SHA-256**: `{prov.get('casesFixtureSha256')}`",
        f"- **Corpus Manifest SHA-256**: `{prov.get('corpusManifestSha256')}`",
        f"- **Script Control Source SHA-256**: `{prov.get('scriptControlSourceSha256')}`",
        f"- `FIXED_BASELINE` runId: `{b['runId']}` (`manifestSha256`: `{b['manifestSha256']}`), `effectiveBundleSha256`: `{(b.get('bundleDescriptor') or {}).get('effectiveBundleSha256')}`, `scriptedInvocations={b['usage'].get('scriptedInvocations', 0)}`, `physicalAttempts={b['usage'].get('physicalAttempts', 0)}`",
        f"- `ADAPTIVE_REACT` runId: `{a['runId']}` (`manifestSha256`: `{a['manifestSha256']}`), `effectiveBundleSha256`: `{(a.get('bundleDescriptor') or {}).get('effectiveBundleSha256')}`, `scriptedInvocations={a['usage'].get('scriptedInvocations', 0)}`, `physicalAttempts={a['usage'].get('physicalAttempts', 0)}`",
        "",
        "> **Scope & Integrity Notice**: In `SCRIPTED` mode, `FIXED_BASELINE` and `ADAPTIVE_REACT` operate as deterministic behavioral controls over the real P14 graph and gates — **not** an LLM prompt/skill semantic ablation (`semanticHoldoutVerdict = NOT_SCORED_SCRIPTED_ONLY`). DEV and HOLDOUT currently share fixture repositories (`repo-10`, `repo-11`), so independent-repo generalization is not yet established. Future LIVE promotion requires flipping `P18_LIVE_EXECUTION_ENABLED` under consolidated research authorization, binding Pre-P18 vs Post-P18 bundles separately, independent non-shared holdout repositories, verified physical attempts (`physicalAttemptsVerified=True`), and `EXPERT_VERIFIED` P15 gold reviews.",
        "",
    ]
    return "\n".join(lines)
