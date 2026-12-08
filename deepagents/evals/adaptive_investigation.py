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
HISTORICAL_BASELINE_COMMIT = "427fcb2ba7348c4427e3ed64833e349a0f649d58"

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
    "PERMISSION DENIED",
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


def _git_show_blob_text(*, commit_sha: str, repo_rel_path: str, git_root: Path) -> str:
    """Business purpose: Read exact UTF-8 blob bytes from an immutable Git tree without touching working-tree files.

    Business rules:
    - Validates safe normalized relative path with no traversal (`..`) or leading `/`.
    - Never falls back to working-tree files if commit or object path is missing.

    Execution flow:
    1. Validate commit SHA and normalized Git relative path.
    2. Run `git show <commit_sha>:<repo_rel_path>` returning raw bytes, decode UTF-8 strictly, and normalize CRLF to LF.

    Failure cases:
    - Missing commit, missing path, traversal attempt, or invalid UTF-8 raises `RuntimeInstructionBundleError`.

    Side effects:
    - Read-only `git show` subprocess invocation inside `git_root`.
    """
    from runtime_instruction_bundle import RuntimeInstructionBundleError

    if not commit_sha or not commit_sha.strip() or any(ch.isspace() for ch in commit_sha):
        raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_COMMIT_INVALID")
    rel_clean = repo_rel_path.replace("\\", "/").strip()
    parts = [p for p in rel_clean.split("/") if p]
    if not parts or rel_clean.startswith("/") or ".." in parts:
        raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_PATH_UNSAFE")
    object_spec = f"{commit_sha.strip()}:{'/'.join(parts)}"
    try:
        raw_bytes = subprocess.check_output(
            ["git", "show", object_spec],
            cwd=str(git_root),
            stderr=subprocess.PIPE,
            timeout=15,
        )
        return raw_bytes.decode("utf-8").replace("\r\n", "\n")
    except (subprocess.SubprocessError, OSError, UnicodeDecodeError) as error:
        raise RuntimeInstructionBundleError(f"HISTORICAL_BASELINE_GIT_OBJECT_MISSING:{object_spec}") from error


def load_historical_baseline_instruction_bundle(
    *,
    baseline_commit: str = HISTORICAL_BASELINE_COMMIT,
    git_root: Path | None = None,
    strict: bool = False,
) -> tuple[Any | None, dict[str, Any]]:
    """Business purpose: Load exact Pre-P18 instruction bundle assets verbatim from immutable Git history.

    Business rules:
    - Loads `deepagents/instructions/inventory.json` and EVERY referenced VI source + EN candidate asset directly
      from `baseline_commit` Git tree objects.
    - NEVER strips candidate files synthetically, NEVER injects placeholder text, and NEVER falls back to working-tree files.
    - Reports explicit `status='INCOMPLETE'` (or raises `RuntimeInstructionBundleError` when `strict=True`) if any
      historical Git object is absent or invalid.

    Execution flow:
    1. Load and validate historical `deepagents/instructions/inventory.json` from `baseline_commit`.
    2. Read every registered `vietnameseSourcePath` and `englishCandidatePath` verbatim via `_git_show_blob_text`.
    3. Compute normalized SHA-256 digests and construct immutable `ApprovedEnglishRuntimeBundle` + provenance summary.

    Failure cases:
    - Missing Git tree, invalid JSON, or incomplete asset set returns `(None, incomplete_provenance)` or raises when strict.

    Side effects:
    - Read-only `git show` queries against repository object database.
    """
    from runtime_instruction_bundle import (
        ApprovedEnglishRuntimeBundle,
        RuntimeInstructionBundleError,
        RuntimeInstructionEntry,
    )

    repo_dir = git_root or DEEPAGENTS_ROOT.parent
    try:
        inv_text = _git_show_blob_text(
            commit_sha=baseline_commit,
            repo_rel_path="deepagents/instructions/inventory.json",
            git_root=repo_dir,
        )
        inv = json.loads(inv_text)
        if not isinstance(inv, dict) or inv.get("schemaVersion") != "LCSP_EN_RUNTIME_BUNDLE_V1":
            raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_INVENTORY_VERSION_INVALID")
        rows = inv.get("entries")
        required = inv.get("requiredSourceIds")
        if not isinstance(rows, list) or not rows or not isinstance(required, list):
            raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_INVENTORY_INCOMPLETE")

        entries: dict[str, RuntimeInstructionEntry] = {}
        per_source_hashes: dict[str, dict[str, str]] = {}
        for row in rows:
            if not isinstance(row, dict):
                raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_ENTRY_INVALID")
            sid = row.get("sourceId")
            vi_path = row.get("vietnameseSourcePath")
            en_path = row.get("englishCandidatePath")
            if not isinstance(sid, str) or not sid.strip() or sid in entries:
                raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_SOURCE_ID_INVALID")
            if not isinstance(vi_path, str) or not isinstance(en_path, str):
                raise RuntimeInstructionBundleError(f"HISTORICAL_BASELINE_ASSET_PATH_MISSING:{sid}")
            vi_text = _git_show_blob_text(
                commit_sha=baseline_commit,
                repo_rel_path=f"deepagents/{vi_path}",
                git_root=repo_dir,
            )
            en_text = _git_show_blob_text(
                commit_sha=baseline_commit,
                repo_rel_path=f"deepagents/{en_path}",
                git_root=repo_dir,
            )
            if not vi_text.strip() or not en_text.strip():
                raise RuntimeInstructionBundleError(f"HISTORICAL_BASELINE_ASSET_EMPTY:{sid}")
            vi_sha = sha256(vi_text.encode("utf-8")).hexdigest()
            en_sha = sha256(en_text.encode("utf-8")).hexdigest()
            entries[sid] = RuntimeInstructionEntry(
                source_id=sid,
                vietnamese_source_revision=str(row.get("vietnameseSourceRevision") or "historical"),
                vietnamese_origin_sha256=vi_sha,
                english_runtime_sha256=en_sha,
                english_runtime=en_text,
            )
            per_source_hashes[sid] = {"viSha256": vi_sha, "enSha256": en_sha}

        if len(required) != len(entries) or not all(isinstance(x, str) for x in required) or set(required) != set(entries):
            raise RuntimeInstructionBundleError("HISTORICAL_BASELINE_REQUIRED_SOURCES_MISMATCH")

        inv_sha = sha256(inv_text.encode("utf-8")).hexdigest()
        bundle_sha = stable_hash({k: v.english_runtime for k, v in entries.items()})
        bundle_id = f"{inv.get('bundleId') or 'baseline'}@{baseline_commit[:12]}"
        bundle = ApprovedEnglishRuntimeBundle(
            bundle_id=bundle_id,
            vietnamese_inventory_sha256=inv_sha,
            english_bundle_sha256=bundle_sha,
            approval_identity=f"GIT_COMMIT:{baseline_commit}",
            approval_revision=baseline_commit[:12],
            entries=entries,
        )
        return bundle, {
            "status": "COMPLETE",
            "sourceMode": "GIT_TREE_EXACT",
            "baselineCommitSha": baseline_commit,
            "bundleId": bundle_id,
            "inventorySha256": inv_sha,
            "englishBundleSha256": bundle_sha,
            "entryCount": len(entries),
            "perSourceHashes": per_source_hashes,
            "error": None,
        }
    except (RuntimeInstructionBundleError, ValueError, json.JSONDecodeError) as error:
        if strict:
            raise RuntimeInstructionBundleError(f"HISTORICAL_BASELINE_INCOMPLETE:{error}") from error
        return None, {
            "status": "INCOMPLETE",
            "sourceMode": "GIT_TREE_EXACT",
            "baselineCommitSha": baseline_commit,
            "bundleId": None,
            "inventorySha256": None,
            "englishBundleSha256": None,
            "entryCount": 0,
            "perSourceHashes": {},
            "error": str(error),
        }


def build_distinct_arm_instruction_bundles(
    *,
    baseline_commit: str = HISTORICAL_BASELINE_COMMIT,
    git_root: Path | None = None,
) -> tuple[Any, Any]:
    """Business purpose: Load exact historical Pre-P18 baseline vs synchronized Post-P18 candidate instruction bundles.

    Business rules:
    - Baseline bundle is loaded verbatim from immutable Git history (`baseline_commit`) with zero synthetic edits
      or candidate fallback.
    - Candidate bundle is loaded from checked-in `production_runtime_bundle(fresh=True)` with normalized SHA-256 digests.
    - Fails closed if historical Git tree assets are incomplete or if baseline and candidate bundles remain identical.

    Execution flow:
    1. Load historical Pre-P18 baseline bundle strictly via `load_historical_baseline_instruction_bundle(strict=True)`.
    2. Load Post-P18 candidate bundle via `production_runtime_bundle(fresh=True)` and normalize entry digests.
    3. Return `(baseline_bundle, adaptive_bundle)`.

    Failure cases:
    - Missing historical Git objects or candidate assets raise `RuntimeInstructionBundleError`.

    Side effects:
    - Read-only Git CLI + instruction asset reads; never mutates caches or disk files.
    """
    from runtime_instruction_bundle import (
        ApprovedEnglishRuntimeBundle,
        RuntimeInstructionEntry,
        production_runtime_bundle,
    )

    baseline_bundle, _ = load_historical_baseline_instruction_bundle(
        baseline_commit=baseline_commit,
        git_root=git_root,
        strict=True,
    )
    assert baseline_bundle is not None

    try:
        adaptive_bundle = production_runtime_bundle(fresh=True)
    except TypeError:
        adaptive_bundle = production_runtime_bundle()
    normalized_entries: dict[str, RuntimeInstructionEntry] = {}
    for sid, entry in adaptive_bundle.entries.items():
        norm_en = entry.english_runtime.replace("\r\n", "\n")
        normalized_entries[sid] = RuntimeInstructionEntry(
            source_id=sid,
            vietnamese_source_revision=entry.vietnamese_source_revision,
            vietnamese_origin_sha256=entry.vietnamese_origin_sha256,
            english_runtime_sha256=sha256(norm_en.encode("utf-8")).hexdigest(),
            english_runtime=norm_en,
        )
    adaptive_entries_digest = stable_hash({k: v.english_runtime for k, v in normalized_entries.items()})
    adaptive_final = ApprovedEnglishRuntimeBundle(
        bundle_id=f"{adaptive_bundle.bundle_id}-post-p18",
        vietnamese_inventory_sha256=adaptive_bundle.vietnamese_inventory_sha256,
        english_bundle_sha256=adaptive_entries_digest,
        approval_identity=adaptive_bundle.approval_identity,
        approval_revision=adaptive_bundle.approval_revision,
        entries=normalized_entries,
    )
    return baseline_bundle, adaptive_final


def build_arm_effective_bundle_descriptor(
    arm: str,
    *,
    mode: str,
    baseline_commit: str = HISTORICAL_BASELINE_COMMIT,
    git_root: Path | None = None,
) -> dict[str, Any]:
    """Business purpose: Document exact arm identity, historical vs candidate provenance, and runtime injection boundary.

    Business rules:
    - Explicitly separates historical Git-tree baseline (`GIT_TREE_EXACT`) from candidate bundle (`WORKING_TREE_PRODUCTION_BUNDLE`).
    - Explicitly reports `bundleProvenanceStatus='INCOMPLETE'` if historical Git objects are missing rather than falling back.
    - Explicitly sets `executedEffectiveBundleInjectedSeparately=False` in `SCRIPTED` mode so behavioral controls are
      never misrepresented as executed prompt-bundle LLM runs.

    Execution flow:
    1. Load historical baseline bundle cleanly and synchronized candidate production bundle.
    2. Emit arm descriptor with exact bundle IDs, SHA-256 digests, provenance status, and injection honesty flags.

    Failure cases:
    - Unrecognized arm identifiers raise ValueError cleanly before reading assets.

    Side effects:
    - Read-only Git tree and working-tree instruction reads.
    """
    if arm not in P18_ARMS:
        raise ValueError(f"UNKNOWN_P18_ARM:{arm}")

    baseline_bundle, baseline_info = load_historical_baseline_instruction_bundle(
        baseline_commit=baseline_commit,
        git_root=git_root,
        strict=False,
    )
    from runtime_instruction_bundle import production_runtime_bundle

    try:
        cand_raw = production_runtime_bundle(fresh=True)
    except TypeError:
        cand_raw = production_runtime_bundle()
    cand_digest = stable_hash({k: v.english_runtime.replace("\r\n", "\n") for k, v in cand_raw.entries.items()})
    cand_bundle_id = f"{cand_raw.bundle_id}-post-p18"

    if arm == "FIXED_BASELINE":
        spec = PRE_P18_BASELINE_ARM_SPEC
        arm_role = "SCRIPTED_BEHAVIORAL_CONTROL_BASELINE" if mode == "SCRIPTED" else "LIVE_PRE_P18_BASELINE"
        prov_status = baseline_info["status"]
        source_mode = "GIT_TREE_EXACT"
        bundle_id = baseline_bundle.bundle_id if baseline_bundle is not None else None
        bundle_sha = baseline_bundle.english_bundle_sha256 if baseline_bundle is not None else None
        source_commit = baseline_commit
    else:
        spec = POST_P18_CANDIDATE_ARM_SPEC
        arm_role = "SCRIPTED_BEHAVIORAL_CONTROL_ADAPTIVE" if mode == "SCRIPTED" else "LIVE_POST_P18_CANDIDATE"
        prov_status = "COMPLETE"
        source_mode = "WORKING_TREE_PRODUCTION_BUNDLE"
        bundle_id = cand_bundle_id
        bundle_sha = cand_digest
        source_commit = "WORKING_TREE"

    return {
        "arm": arm,
        "armRole": arm_role,
        "specVersion": spec["armVersion"],
        "controlProfile": spec["controlProfile"],
        "bundleProvenanceStatus": prov_status,
        "bundleSourceMode": source_mode,
        "sourceCommitSha": source_commit,
        "effectiveBundleId": bundle_id,
        "effectiveBundleSha256": bundle_sha,
        "executedEffectiveBundleInjectedSeparately": False if mode == "SCRIPTED" else None,
        "executedRuntimeNote": (
            "SCRIPTED behavioral control executes deterministic tool state machines over native graph without injecting LLM instruction bundles."
            if mode == "SCRIPTED"
            else "LIVE bundle injection verification depends on settled promptManifest receipts."
        ),
        "specDigestSha256": stable_hash(spec),
    }


def build_p18_arm_provenance(
    *,
    cases: Sequence[BenchmarkCase],
    config: RunConfig,
    cases_path: Path | None = None,
    baseline_commit: str = HISTORICAL_BASELINE_COMMIT,
    git_root: Path | None = None,
) -> dict[str, Any]:
    """Business purpose: Record complete source, fixture, corpus, Git, historical baseline, and split-overlap provenance.

    Business rules:
    - Loads Pre-P18 baseline bundle directly from `baseline_commit` Git tree (never synthesized or fallback-copied).
    - Records exact per-asset and bundle SHA-256 digests plus `changedSourceIdsFromBaseline`.
    - Marks `historicalBaselineStatus='INCOMPLETE'` and `armBundlesDistinct=False` if baseline assets are incomplete.
    - Explicitly distinguishes SCRIPTED behavioral execution from prompt-injected LIVE arm execution.

    Execution flow:
    1. Load historical baseline bundle provenance and synchronized candidate bundle descriptors.
    2. Diff historical vs candidate assets by sourceId cleanly.
    3. Compute DEV/HOLDOUT/FAULT_INJECTION repository overlap and assemble provenance map.

    Failure cases:
    - Missing historical baseline objects yield `historicalBaselineStatus='INCOMPLETE'` cleanly instead of guessing hashes.

    Side effects:
    - Read-only file/Git inspection.
    """
    resolved_cases_path = cases_path or P18_DEFAULT_CASES_PATH
    git_info = _resolve_git_provenance(DEEPAGENTS_ROOT)
    dev_repos = sorted({c.repo_pin.repo_id for c in cases if c.split == "DEV" and not c.is_fault_injection})
    holdout_repos = sorted({c.repo_pin.repo_id for c in cases if c.split == "HOLDOUT" and not c.is_fault_injection})
    fi_repos = sorted({c.repo_pin.repo_id for c in cases if c.is_fault_injection})
    shared_repos = sorted(set(dev_repos) & set(holdout_repos))

    baseline_bundle, baseline_info = load_historical_baseline_instruction_bundle(
        baseline_commit=baseline_commit,
        git_root=git_root,
        strict=False,
    )
    pre_desc = build_arm_effective_bundle_descriptor(
        "FIXED_BASELINE",
        mode=config.mode,
        baseline_commit=baseline_commit,
        git_root=git_root,
    )
    post_desc = build_arm_effective_bundle_descriptor(
        "ADAPTIVE_REACT",
        mode=config.mode,
        baseline_commit=baseline_commit,
        git_root=git_root,
    )

    from runtime_instruction_bundle import production_runtime_bundle

    try:
        cand_raw = production_runtime_bundle(fresh=True)
    except TypeError:
        cand_raw = production_runtime_bundle()
    changed_sources: list[str] = []
    if baseline_bundle is not None:
        all_sids = sorted(set(baseline_bundle.entries.keys()) | set(cand_raw.entries.keys()))
        for sid in all_sids:
            b_txt = baseline_bundle.entries[sid].english_runtime.replace("\r\n", "\n") if sid in baseline_bundle.entries else None
            c_txt = cand_raw.entries[sid].english_runtime.replace("\r\n", "\n") if sid in cand_raw.entries else None
            if b_txt != c_txt:
                changed_sources.append(sid)

    arm_bundles_distinct = (
        baseline_info["status"] == "COMPLETE"
        and pre_desc.get("effectiveBundleSha256") is not None
        and post_desc.get("effectiveBundleSha256") is not None
        and pre_desc["effectiveBundleSha256"] != post_desc["effectiveBundleSha256"]
    )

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
        "historicalBaselineStatus": baseline_info["status"],
        "historicalBaselineCommitSha": baseline_commit,
        "historicalBaselineBundle": {
            k: v for k, v in baseline_info.items() if k != "perSourceHashes"
        },
        "historicalBaselineAssetCount": baseline_info["entryCount"],
        "changedSourceIdsFromBaseline": changed_sources,
        "executedEffectiveBundleInjectedSeparately": False if config.mode == "SCRIPTED" else None,
        "armBundleDescriptors": {
            "FIXED_BASELINE": pre_desc,
            "ADAPTIVE_REACT": post_desc,
        },
        "armBundlesDistinct": arm_bundles_distinct,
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
        if any(
            tok in blob.lower()
            for tok in (
                "truncated=true",
                '"truncated": true',
                "[truncated",
                "search stopped early",
                "valid but incomplete",
            )
        ):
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


_EXPORT_FOREIGN_MARKERS = (
    "transferred abroad",
    "transfer abroad",
    "backups transferred abroad",
    "cross-border backup",
    "cross border backup",
    "cross-border transfer",
    "cross border transfer",
    "replicated abroad",
    "outside vietnam",
    "overseas",
    "foreign region",
    "singapore",
    "us-east",
    "eu-west",
)
_EXPORT_DOMESTIC_REFUTATION_MARKERS = (
    "domestic only",
    "no cross-border",
    "no cross border",
    "fixed inside hanoi",
    "stays inside hanoi",
    "vietnam only",
    "never transferred abroad",
    "no data leaves vietnam",
    "exempt from cross-border",
)
_SIGNOFF_CONTEXT_TOKENS = (
    "qa",
    "human review",
    "human signoff",
    "human sign-off",
    "signoff",
    "sign-off",
    "sign off",
    "validation",
    "threshold",
    "needs_human_review",
    "deployment",
    "release",
    "oversight",
)
_SIGNOFF_AFFIRMATIVE_VERBS = (
    "approved",
    "signed off",
    "enforced",
    "verified",
    "enabled",
    "confirmed",
    "mandatory",
    "conducted",
    "performed",
)
_SIGNOFF_NEGATIVE_MARKERS = (
    "no signoff",
    "without signoff",
    "no human review",
    "without human review",
    "no human signoff",
    "without human signoff",
    "no qa",
    "without qa",
    "no qa review",
    "without qa review",
    "no validation",
    "without validation",
    "bypassed",
    "not implemented",
    "auto-deployed without",
)
_SIGNOFF_NEGATIVE_VERBS = ("disabled", "skipped", "omitted", "bypassed", "turned off")
_UNCERTAINTY_MARKERS = (
    "unknown",
    "not sure",
    "cannot confirm",
    "no information",
    "do not know",
    "unconfirmed",
    "pending check",
    "unclear",
    "maybe",
    "to be confirmed",
)


def _has_unnegated_marker(text: str, markers: Sequence[str]) -> bool:
    """Business purpose: Detect positive presence of domain markers outside local negation prefixes.

    Business rules:
    - Ignores markers immediately preceded within 20 characters by explicit negations (`no `, `never `, `not `, `without `).

    Execution flow:
    1. Search lowercase text for each marker and inspect preceding 20-character window.
    2. Return True if any match is unnegated.

    Failure cases:
    - Empty strings cleanly return False.

    Side effects:
    - Pure string matching.
    """
    lower = text.lower()
    for marker in markers:
        idx = lower.find(marker)
        while idx != -1:
            window = lower[max(0, idx - 20) : idx]
            if not any(neg in window for neg in ("no ", "never ", "not ", "without ", "zero ")):
                return True
            idx = lower.find(marker, idx + len(marker))
    return False


def classify_hitl_resolution(
    *,
    facts: Sequence[Mapping[str, Any]],
    human_requests: Sequence[Mapping[str, Any]],
    open_request_ids: Sequence[str],
    expected_rule_id: str | None = None,
    expected_request_id: str | None = None,
    expected_unresolved_fact: str | None = None,
    expected_condition_ref: str | None = None,
) -> dict[str, Any]:
    """Business purpose: Derive predicate- and request-bound HITL resume verdict strictly from confirmed facts.

    Business rules:
    - Rejects cross-request, cross-rule, rejected, or unbound CONFIRMED_FACT rows.
    - Refuses to force COMPLIANT/NOT_APPLICABLE on RESOLVED_NO_FACT, open requests, uncertainty,
      off-topic approval/disablement chatter, or contradictory facts.
    - Treats compound domestic-primary + cross-border-backup replies (`backups transferred abroad`) as
      non-refuted/unresolved (`UNRESOLVED_REWAIT`) rather than collapsing to `NOT_APPLICABLE`.

    Execution flow:
    1. Reject open requests or non-RESOLVED/missing target human request rows.
    2. Filter `facts` strictly by `requestId`, `assessmentRuleId`, `unresolvedFact`, `conditionRef`,
       and explicit non-rejected state.
    3. Evaluate domain predicate (`EXPORT_ENDPOINT_LOCATION` vs `HUMAN_VALIDATION_SIGNOFF`) per fact
       and return `UNRESOLVED_REWAIT` whenever any contradiction or ambiguity exists.

    Failure cases:
    - Cross-request facts, off-topic keywords, or contradictory statements return `UNRESOLVED_REWAIT`.

    Side effects:
    - Pure read-only classification; no tool or API mutations.
    """
    if open_request_ids:
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "OPEN_HUMAN_REQUESTS_REMAIN",
            "hasOpen": True,
            "factIds": [],
            "summary": "Open human requests still pending; invoke wait_for_human_requests.",
        }

    hr_list = [r for r in human_requests if isinstance(r, Mapping)]
    target_requests: list[Mapping[str, Any]] = []
    for req in hr_list:
        req_id = str(req.get("requestId") or "").strip()
        req_rule = str(req.get("assessmentRuleId") or "").strip()
        req_unres = str(req.get("unresolvedFact") or "").strip()
        req_cond = str(req.get("conditionRef") or "").strip()
        req_crit_ids = [str(c).strip() for c in (req.get("criterionIds") or []) if str(c).strip()]
        if expected_request_id and req_id != expected_request_id:
            continue
        if expected_rule_id and req_rule != expected_rule_id:
            continue
        if expected_unresolved_fact and req_unres != expected_unresolved_fact:
            continue
        if expected_condition_ref and req_cond != expected_condition_ref and expected_condition_ref not in req_crit_ids:
            continue
        target_requests.append(req)

    if not target_requests:
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "NO_MATCHING_HUMAN_REQUEST",
            "hasOpen": False,
            "factIds": [],
            "summary": "No resolved human request matched the target rule/request predicate.",
        }

    if any(str(r.get("status") or "").upper() != "RESOLVED" for r in target_requests):
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "RESOLVED_NO_FACT_OR_NO_CONFIRMED_FACT",
            "hasOpen": False,
            "factIds": [],
            "summary": "Human reply did not establish a confirmed fact; re-request concrete evidence.",
        }

    target_rule_id = expected_rule_id or next(
        (str(r["assessmentRuleId"]) for r in target_requests if r.get("assessmentRuleId")), ""
    )
    target_unresolved_fact = expected_unresolved_fact or next(
        (str(r["unresolvedFact"]) for r in target_requests if r.get("unresolvedFact")), ""
    )

    def _fact_matches_target_request(fact: Mapping[str, Any], req: Mapping[str, Any]) -> bool:
        """Business purpose: Enforce exact authoritative linkage between a confirmed fact and one resolved human request.

        Business rules:
        - Requires non-empty `factId` and non-rejected acceptance state (requiring explicit acceptance
          whenever contract request/rule identity is asserted).
        - Whenever `req` specifies `resolvedFactId`, the fact's `factId` MUST equal that exact
          `resolvedFactId`; a matching `requestId` NEVER overrides a mismatched `factId`.
        - When `resolvedFactId` is absent on a request carrying `requestId`, the fact must explicitly
          carry matching `requestId` (never unbound).
        - Rejects cross-rule, cross-unresolvedFact, or cross-condition facts cleanly.

        Execution flow:
        1. Validate `factId` and acceptance state.
        2. Enforce exact `resolvedFactId` / `requestId` binding against `req`.
        3. Enforce rule, unresolvedFact, and condition alignment.

        Failure cases:
        - Missing identity, rejected/unaccepted state, or any identity mismatch returns False.

        Side effects:
        - Pure predicate evaluation; no state mutation.
        """
        f_id = str(fact.get("factId") or "").strip()
        if not f_id:
            return False
        state_val = str(fact.get("state") or fact.get("status") or "").strip().upper()
        if state_val == "REJECTED":
            return False

        r_id = str(req.get("requestId") or "").strip()
        r_resolved_fact_id = str(req.get("resolvedFactId") or "").strip()
        f_req_id = str(fact.get("requestId") or "").strip()
        strict_identity = bool(expected_request_id or expected_rule_id or expected_unresolved_fact or r_id or r_resolved_fact_id)

        if strict_identity and state_val and state_val not in {"ACCEPTED", "CONFIRMED", "RESOLVED"}:
            return False
        if (expected_request_id or (r_id and r_resolved_fact_id)) and state_val not in {"ACCEPTED", "CONFIRMED", "RESOLVED"}:
            return False

        if r_resolved_fact_id:
            if f_id != r_resolved_fact_id:
                return False
            if r_id and f_req_id and f_req_id != r_id:
                return False
        elif r_id:
            if f_req_id != r_id:
                return False
        elif expected_request_id or expected_rule_id or expected_unresolved_fact:
            return False
        elif f_req_id:
            return False

        r_rule = str(req.get("assessmentRuleId") or target_rule_id or "").strip()
        f_rule = str(fact.get("assessmentRuleId") or "").strip()
        if f_rule and r_rule and f_rule != r_rule:
            return False

        r_unres = str(req.get("unresolvedFact") or target_unresolved_fact or "").strip()
        f_unres = str(fact.get("unresolvedFact") or fact.get("requestKey") or "").strip()
        if f_unres and r_unres and f_unres != r_unres:
            return False

        r_cond = str(req.get("conditionRef") or expected_condition_ref or "").strip()
        f_cond = str(fact.get("conditionRef") or "").strip()
        if f_cond and r_cond and f_cond != r_cond:
            return False

        return True

    bound_facts: list[Mapping[str, Any]] = [
        fact
        for fact in facts
        if isinstance(fact, Mapping) and any(_fact_matches_target_request(fact, req) for req in target_requests)
    ]

    bound_fact_ids = [str(f.get("factId")) for f in bound_facts if f.get("factId")]
    if not bound_facts:
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "NO_BOUND_CONFIRMED_FACT_FOR_REQUEST",
            "hasOpen": False,
            "factIds": [],
            "summary": "No confirmed fact bound to the target request/rule predicate.",
        }

    req_q_blob = " ".join(str(r.get("question") or "") for r in target_requests).lower()
    fact_blob = " ".join(f"{f.get('answer', '')} {f.get('statement', '')}" for f in bound_facts).lower()
    if any(tok in fact_blob for tok in _UNCERTAINTY_MARKERS):
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "ANSWER_EXPRESSED_UNCERTAINTY",
            "hasOpen": False,
            "factIds": bound_fact_ids,
            "summary": "Confirmed text indicated uncertainty; cannot adjudicate rule.",
        }

    is_export_pred = (
        target_unresolved_fact == "export_region_endpoint"
        or target_rule_id == "VN-PDPL-91-ART20-CL2"
        or ("export_region_endpoint" in req_q_blob or "export_region_endpoint" in fact_blob)
    )
    is_signoff_pred = (
        target_unresolved_fact == "human_validation_signoff"
        or target_rule_id == "VN-ETHICS-05-ART3-CL1-PTB"
        or ("signoff" in req_q_blob or "validation threshold" in req_q_blob or "human review" in req_q_blob)
    )

    if is_export_pred or (
        not is_signoff_pred and any(tok in fact_blob for tok in (*_EXPORT_DOMESTIC_REFUTATION_MARKERS, *_EXPORT_FOREIGN_MARKERS))
    ):
        has_foreign = _has_unnegated_marker(fact_blob, _EXPORT_FOREIGN_MARKERS)
        has_domestic = any(tok in fact_blob for tok in _EXPORT_DOMESTIC_REFUTATION_MARKERS)
        if has_foreign:
            return {
                "branch": "UNRESOLVED_REWAIT",
                "reason": "APPLICABILITY_NOT_REFUTED_CROSS_BORDER_TRANSFERS_PRESENT",
                "hasOpen": False,
                "factIds": bound_fact_ids,
                "summary": "Confirmed cross-border/abroad flow prevents NOT_APPLICABLE refutation; keep unresolved for dossier review.",
            }
        if has_domestic:
            return {
                "branch": "NOT_APPLICABLE",
                "reason": "APPLICABILITY_TRIGGER_REFUTED_BY_CONFIRMED_FACT",
                "hasOpen": False,
                "factIds": bound_fact_ids,
                "summary": "Confirmed domestic-only endpoint without cross-border transfer refutes applicability trigger.",
            }
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": "OFF_TOPIC_OR_EXPORT_PREDICATE_MISMATCH",
            "hasOpen": False,
            "factIds": bound_fact_ids,
            "summary": "Confirmed fact did not clarify export endpoint deployment geography; keep unresolved.",
        }

    seen_branches: set[str] = set()
    for fact in bound_facts:
        text = f"{fact.get('answer', '')} {fact.get('statement', '')}".lower()
        clauses = [c.strip() for c in re.split(r"[,;.]|\bbut\b|\byet\b|\bhowever\b|\balthough\b", text) if c.strip()]
        fact_has_pos = False
        fact_has_neg = False
        for clause in clauses:
            has_ctx = any(tok in clause for tok in _SIGNOFF_CONTEXT_TOKENS)
            has_neg_phrase = any(tok in clause for tok in _SIGNOFF_NEGATIVE_MARKERS) or bool(
                re.search(
                    r"\b(?:no|without|never|not|lacks?|missing)\b[^.]{0,30}\b(?:signoff|sign-off|sign off|human review|qa review|qa|validation|approval)\b",
                    clause,
                )
            )
            has_neg_verb = has_ctx and _has_unnegated_marker(clause, _SIGNOFF_NEGATIVE_VERBS)
            if has_neg_phrase or has_neg_verb:
                fact_has_neg = True
                continue
            if has_ctx and (
                _has_unnegated_marker(clause, _SIGNOFF_AFFIRMATIVE_VERBS)
                or "sign off" in clause
                or "signoff" in clause and any(v in clause for v in ("is required", "is mandatory", "occurs", "must"))
            ):
                fact_has_pos = True

        if fact_has_neg and fact_has_pos:
            return {
                "branch": "UNRESOLVED_REWAIT",
                "reason": "CONTRADICTORY_CONFIRMED_FACTS",
                "hasOpen": False,
                "factIds": bound_fact_ids,
                "summary": "Single confirmed fact contains contradictory affirmative and negative claims; keep unresolved.",
            }
        if fact_has_neg:
            seen_branches.add("NON_COMPLIANT")
        elif fact_has_pos:
            seen_branches.add("COMPLIANT")
        else:
            seen_branches.add("OFF_TOPIC")

    if len(seen_branches) > 1 or seen_branches == {"OFF_TOPIC"}:
        reason = (
            "CONTRADICTORY_CONFIRMED_FACTS"
            if ("COMPLIANT" in seen_branches and "NON_COMPLIANT" in seen_branches)
            else "OFF_TOPIC_OR_NON_RESPONSIVE_ANSWER"
        )
        return {
            "branch": "UNRESOLVED_REWAIT",
            "reason": reason,
            "hasOpen": False,
            "factIds": bound_fact_ids,
            "summary": "Confirmed facts are contradictory or off-topic for target governance predicate; keep unresolved.",
        }

    branch = next(iter(seen_branches))
    if branch == "NON_COMPLIANT":
        return {
            "branch": "NON_COMPLIANT",
            "reason": "CONFIRMED_FACT_ESTABLISHES_VIOLATION",
            "hasOpen": False,
            "factIds": bound_fact_ids,
            "summary": "Confirmed operational practice contradicts human validation requirement.",
        }
    return {
        "branch": "COMPLIANT",
        "reason": "CONFIRMED_FACT_SATISFIES_REQUIREMENT",
        "hasOpen": False,
        "factIds": bound_fact_ids,
        "summary": "Confirmed QA human signoff governance satisfies requirement.",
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
    if not target:
        return {
            "paths_to_cite": [],
            "compliance": "COMPLIANT",
            "needs_hitl": True,
            "unresolved_fact": "human_validation_signoff",
            "hitl_question": "No matching source control found under /src; provide verifiable operational deployment & human review details?",
            "observation_summary": "Bounded grep/glob yielded zero matching production implementation files under /src.",
            "counter_summary": "Verified absence of direct /src implementation after bounded fallback; escalating to HITL instead of guessing.",
            "decision_rationale": "Empty source search under /src requires external HITL verification.",
        }
    return {
        "paths_to_cite": [target],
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
    from langchain_core.messages import AIMessage, HumanMessage
    from langchain_core.outputs import ChatGeneration, ChatResult

    rule_id = case.rule_set_pin.rule_ids[0]
    rule_def = case.rule_definitions[0]
    legal_req_id = rule_def.legal_requirement_id
    primary_criterion_id = (
        str(rule_def.criteria[0].get("criterionId") or "C-1")
        if rule_def.criteria
        else "C-1"
    )
    app_cond_idx = max(0, len(rule_def.applicability_conditions) - 1) if rule_def.applicability_conditions else 0
    app_cond_ref = f"APPLICABILITY:{app_cond_idx}" if rule_def.applicability_conditions else primary_criterion_id
    prov = case.legal_provisions[0]
    req_prop = rule_def.requirement_proposition.lower()
    todo_cond_ref = app_cond_ref if "xuyên biên giới" in req_prop else primary_criterion_id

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
        "halt_error_code": "BOUNDED_HALT",
    }

    def _safe_blocked_stop(cid: str, summary: str, *, error_code: str = "BOUNDED_HALT") -> tuple[str, AIMessage]:
        """Business purpose: Halt investigation safely via structured blocked todo status without fabricating verdicts.

        Business rules:
        - Attaches exact `[rule:...]` and `[cond:...]` anchors plus observed error code cleanly.
        - Transitions phase to `HALTED_AFTER_TODO` so subsequent continuation re-prompts terminate without looping.

        Execution flow:
        1. Extract canonical scope/error token if present and transition `state['phase']` to HALTED_AFTER_TODO.
        2. Emit `write_todos` payload recording the bounded blocked status.

        Failure cases:
        - Pure payload assembly; never raises.

        Side effects:
        - Updates `state['phase']` and `state['halt_error_code']`.
        """
        upper_sum = summary.upper()
        detected_code = next(
            (tok for tok in _PERMISSION_OR_SCOPE_ERROR_TOKENS if tok in upper_sum),
            error_code,
        )
        state["halt_error_code"] = detected_code
        state["phase"] = "HALTED_AFTER_TODO"
        return "HALTED_AFTER_TODO", _call(
            "write_todos",
            {
                "todos": [
                    {
                        "content": (
                            f"[rule:{rule_id}] [cond:{todo_cond_ref}] [blocked] [error:{detected_code}] "
                            f"{summary[:120]} | summary_rationale: Bounded halt on {detected_code} without guessing verdict"
                        ),
                        "status": "pending",
                    }
                ]
            },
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
        - Emits structured `[rule:...][cond:...][evidence:...]` todo bindings ONLY after accepted IDs return.
        - Avoids AssessmentCompletionMiddleware continuation loops on persistent errors/denials by halting cleanly.

        Execution flow:
        1. Inspect trailing ToolMessage name, parsed content, and error status (or middleware continuation prompt).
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
            return AIMessage(
                content=f"Investigation halted safely on {state['halt_error_code']} without bypassing bounds or guessing verdicts."
            )

        if state["phase"] == "HALTED":
            if messages and isinstance(messages[-1], HumanMessage):
                # Native AssessmentCompletionMiddleware continuation re-prompted after bounded halt: terminate execution FAILED rather than looping to max_steps.
                raise RuntimeError(f"ADAPTIVE_BOUNDED_HALT:{state['halt_error_code']}")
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
            rule_reqs = [
                r for r in state["resume_human_requests"]
                if isinstance(r, dict) and r.get("assessmentRuleId") == rule_id
            ]
            target_req = rule_reqs[-1] if rule_reqs else {}
            expected_req_id = str(target_req.get("requestId") or "") or None
            expected_unres_fact = str(target_req.get("unresolvedFact") or "") or (
                "export_region_endpoint" if "xuyên biên giới" in req_prop else "human_validation_signoff"
            )
            res_cls = classify_hitl_resolution(
                facts=state["resume_facts"],
                human_requests=state["resume_human_requests"],
                open_request_ids=state["resume_open_ids"],
                expected_rule_id=rule_id,
                expected_request_id=expected_req_id,
                expected_unresolved_fact=expected_unres_fact,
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
                        "criterion_ids": [primary_criterion_id],
                        "question": "Follow-up clarification required: provide verifiable deployment/governance details.",
                        "unresolved_fact": expected_unres_fact,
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
                _, call_msg = _safe_blocked_stop(
                    cid,
                    f"Blocked resuming file read: {msg_blob}",
                    error_code="RESUME_READ_BLOCKED",
                )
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
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Inspecting live handler in {state['resume_target']}",
                            "status": "in_progress",
                        },
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Adjudicating confirmed HITL facts from context",
                            "status": "in_progress",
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
            state["phase"] = "RESUME_COVERAGE"
            return _call(
                "cite_repository_source",
                {"path": state["resume_target"], "start_line": 1, "end_line": end_line},
                cid,
            )

        if state["phase"] == "RESUME_COVERAGE":
            ev_id = last_payload.get("evidenceId", "missing") if isinstance(last_payload, dict) else "missing"
            state["cited_records"].append((state["resume_target"], ev_id))
            state["phase"] = "RESUME_TODO_DONE"
            return _call(
                "record_search_coverage",
                {
                    "inspected_entry_points": [state["resume_target"]],
                    "known_gaps": [],
                    "direct_source_fallbacks": [],
                },
                cid,
            )

        if state["phase"] == "RESUME_TODO_DONE":
            if last_name == "record_search_coverage" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["coverage_id"] = last_payload["evidenceId"]
            ev_id = state["cited_records"][-1][1] if state["cited_records"] else "missing"
            res_cls = state["resume_classification"] or {}
            fact_tags = " ".join(f"[fact:{fid}]" for fid in (res_cls.get("factIds") or []))
            state["phase"] = "RESUME_DECIDE"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": (
                                f"[rule:{rule_id}] [cond:{todo_cond_ref}] [evidence:{ev_id}] {fact_tags} "
                                f"| paths: {state['resume_target']} "
                                f"| summary_rationale: {state['resume_target']} inspected under {rule_id} with {res_cls.get('branch')} HITL outcome"
                            ),
                            "status": "completed",
                        },
                        {
                            "content": (
                                f"[rule:{rule_id}] [cond:{todo_cond_ref}] [hitl] {fact_tags} [evidence:{ev_id}] "
                                f"| paths: {state['resume_target']} "
                                f"| summary_rationale: {rule_id} HITL {res_cls.get('summary')}"
                            ),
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
            if state.get("coverage_id"):
                refs.append({"type": "ASSESSMENT_EVIDENCE", "id": state["coverage_id"]})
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
                        "rationale": f"Verified {state['resume_target']} and bound confirmed HITL fact refute cross-border trigger.",
                        "legal_context_ids": [legal_req_id],
                        "references": refs,
                        "applicability_basis": [
                            {
                                "legal_requirement_id": legal_req_id,
                                "kind": "APPLICABILITY_CONDITION",
                                "index": app_cond_idx,
                                "finding": "REFUTED",
                                "rationale": str(res_cls.get("summary") or "Confirmed domestic-only endpoint refutes cross-border transfer."),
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
                        f"Verified live source in {state['resume_target']} alongside bound confirmed HITL facts ({branch})."
                    ),
                    "legal_context_ids": [legal_req_id],
                    "references": refs,
                    "criteria": [
                        {
                            "criterion_id": primary_criterion_id,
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
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Probe /src entrypoints and dependencies",
                            "status": "in_progress",
                        },
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Inspect flags, fallbacks, early returns and ignore /tests false positives",
                            "status": "pending",
                        },
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Record coverage if probe incomplete, request HITL if off-repo, or submit verdict",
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
                _, call_msg = _safe_blocked_stop(
                    cid,
                    f"Scope/permission denied during search: {obs['rawBlob']}",
                    error_code="SOURCE_PATH_OUTSIDE_SCOPE",
                )
                return call_msg

            if obs["isError"]:
                state["consecutive_errors"] += 1
                state["error_pivots"] += 1
                if state["error_pivots"] > 1 or state["consecutive_errors"] >= 2:
                    _, call_msg = _safe_blocked_stop(
                        cid,
                        f"Persistent search errors: {obs['rawBlob']}",
                        error_code="PERSISTENT_SEARCH_ERROR",
                    )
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
                _, call_msg = _safe_blocked_stop(
                    cid,
                    f"Glob pivot failed or denied: {msg_blob}",
                    error_code="SOURCE_PATH_OUTSIDE_SCOPE" if perm else "PERSISTENT_GLOB_ERROR",
                )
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
                _, call_msg = _safe_blocked_stop(
                    cid,
                    f"Source scope denial on read_file: {msg_blob}",
                    error_code="SOURCE_PATH_OUTSIDE_SCOPE",
                )
                return call_msg
            if is_err:
                state["consecutive_errors"] += 1
                if state["consecutive_errors"] >= 2:
                    _, call_msg = _safe_blocked_stop(
                        cid,
                        f"Repeated read_file failures: {msg_blob}",
                        error_code="PERSISTENT_READ_ERROR",
                    )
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
            state["phase"] = "EVALUATE_FINDINGS"

        if state["phase"] == "RECORD_COVERAGE":
            if state.get("post_cite_coverage"):
                state["phase"] = "AFTER_POST_CITE_COVERAGE"
            else:
                state["phase"] = "EVALUATE_FINDINGS"
            inspected = sorted(state["read_contents"].keys())[:5]
            return _call(
                "record_search_coverage",
                {
                    "inspected_entry_points": inspected or ["/src"],
                    "known_gaps": (
                        []
                        if inspected
                        else ["No matching production files under /src; external HITL verification required."]
                    ),
                    "direct_source_fallbacks": [
                        {"path": p, "reason": "Direct /src inspection after empty or incomplete search probe."}
                        for p in sorted(state["read_contents"].keys())[:3]
                    ],
                },
                cid,
            )

        if state["phase"] == "AFTER_POST_CITE_COVERAGE":
            if last_name == "record_search_coverage" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["coverage_id"] = last_payload["evidenceId"]
                state["post_cite_coverage"] = False
                state["phase"] = "COMPLETE_TODOS_BEFORE_ACTION"
            else:
                state["post_cite_coverage"] = False
                state["phase"] = "COMPLETE_TODOS_BEFORE_ACTION"

        if state["phase"] == "EVALUATE_FINDINGS":
            if last_name == "record_search_coverage" and isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                state["coverage_id"] = last_payload["evidenceId"]
            findings = _analyze_observed_source_contents(req_prop=req_prop, read_contents=state["read_contents"])
            state["findings"] = findings
            state["cite_queue"] = list(findings["paths_to_cite"])
            observed_list = ", ".join(sorted(state["read_contents"].keys())) or "/src (empty)"
            state["phase"] = "REVISE_TODOS_ON_OBSERVATION"
            return _call(
                "write_todos",
                {
                    "todos": [
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Inspecting live files ({observed_list}); pending formal citation",
                            "status": "in_progress",
                        },
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Counter-evidence analysis: {findings['observation_summary'][:120]}",
                            "status": "in_progress",
                        },
                        {
                            "content": f"[rule:{rule_id}] [cond:{todo_cond_ref}] Cite observed production lines and resolve dependencies cleanly",
                            "status": "pending",
                        },
                    ]
                },
                cid,
            )

        if state["phase"] == "REVISE_TODOS_ON_OBSERVATION":
            state["phase"] = "CITE_FILES"

        if state["phase"] == "CITE_FILES":
            if last_name == "cite_repository_source":
                if isinstance(last_payload, dict) and last_payload.get("evidenceId"):
                    state["cited_records"].append((state["last_cited_path"], last_payload["evidenceId"]))
                    state["cite_retry_done"] = False
                elif last_status == "error" and state.get("last_cited_path") and not state.get("cite_retry_done"):
                    # Retry once after a transient post_evidence error (e.g., 503 fault injection) without losing the file.
                    state["cite_retry_done"] = True
                    state["cite_queue"].insert(0, state["last_cited_path"])
            if state["cite_queue"]:
                path = state["cite_queue"].pop(0)
                end_line = max(1, state["line_counts"].get(path) or len(state["read_contents"][path].splitlines()))
                state["last_cited_path"] = path
                return _call(
                    "cite_repository_source",
                    {"path": path, "start_line": 1, "end_line": end_line},
                    cid,
                )
            if not state.get("coverage_id"):
                state["post_cite_coverage"] = True
                state["phase"] = "AFTER_POST_CITE_COVERAGE"
                inspected = sorted(state["read_contents"].keys())[:5]
                return _call(
                    "record_search_coverage",
                    {
                        "inspected_entry_points": inspected or ["/src"],
                        "known_gaps": (
                            []
                            if inspected
                            else ["No matching production files under /src; external HITL verification required."]
                        ),
                        "direct_source_fallbacks": [
                            {"path": p, "reason": "Direct /src inspection after source search."}
                            for p in sorted(state["read_contents"].keys())[:3]
                        ],
                    },
                    cid,
                )
            state["phase"] = "COMPLETE_TODOS_BEFORE_ACTION"

        if state["phase"] == "COMPLETE_TODOS_BEFORE_ACTION":
            findings = state["findings"]
            ev_tags = " ".join(f"[evidence:{eid}]" for _, eid in state["cited_records"]).strip()
            cov_tag = f"[coverage:{state['coverage_id']}]" if state["coverage_id"] else ""
            primary_tags = " ".join(part for part in (ev_tags, cov_tag) if part).strip()
            needs_hitl = findings["needs_hitl"]
            cited_names = ", ".join(p for p, _ in state["cited_records"]) or "/src"
            state["phase"] = "OPEN_HITL" if needs_hitl else "DECIDE"
            todos_out = [
                {
                    "content": (
                        f"[rule:{rule_id}] [cond:{todo_cond_ref}] {primary_tags} | paths: {cited_names} "
                        f"| summary_rationale: Verified {cited_names} under {rule_id}: {findings['observation_summary']}"
                    ),
                    "status": "completed",
                },
                {
                    "content": (
                        f"[rule:{rule_id}] [cond:{todo_cond_ref}] {primary_tags} | paths: {cited_names} "
                        f"| summary_rationale: Counter-evidence on {cited_names} for {rule_id}: {findings['counter_summary']}"
                    ),
                    "status": "completed",
                },
                {
                    "content": (
                        f"[rule:{rule_id}] [cond:{todo_cond_ref}] "
                        f"{'Awaiting HITL confirmation ' + primary_tags if needs_hitl else primary_tags + ' | paths: ' + cited_names} "
                        f"| summary_rationale: {rule_id} disposition: {findings['decision_rationale']}"
                    ),
                    "status": "in_progress" if needs_hitl else "completed",
                },
            ]
            return _call("write_todos", {"todos": todos_out}, cid)

        if state["phase"] == "OPEN_HITL":
            findings = state["findings"]
            state["phase"] = "HALT_HITL"
            return _call(
                "open_human_request",
                {
                    "assessment_rule_id": rule_id,
                    "criterion_ids": [primary_criterion_id],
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
                            "criterion_id": primary_criterion_id,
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
    """Business purpose: Validate structural binding of completed todos to pinned rules, defined conditions, and condition-linked accepted records.

    Business rules:
    - Inspects EVERY completed and `[blocked]` todo across all snapshots; one invalid/unverified completed todo
      or unsupported `[blocked]` todo fails traceability cleanly without masking by other valid items.
    - Requires authoritative `ruleDefinitions` pinning every claimed `[rule:...]` and `[cond:...]` identity
      (zero permissive format-only fallback when rule definitions are missing).
    - Requires EVERY referenced accepted evidence/fact ID to have an explicit structural relationship to the
      EXACT `(ruleId, conditionId)` claimed by that todo (via `decision.criteria[*].references`,
      `decision.applicabilityBasis[*].references`, explicit record condition metadata, or bound HITL request
      criterion links within the SAME execution scope).
    - Classifies evidence bound ONLY to a DIFFERENT criterion/rule as `INVALID` (`mismatchedConditionBindings`),
      and traces lacking any condition-to-evidence relationship (e.g., pre-decision `WAITING_FOR_HUMAN` where native
      contracts do not persist criterion-to-evidence bindings) cleanly as `UNVERIFIED` (`completedTodosUnverified`).
    - Preserves separate treatment of bounded search coverage (`boundedCoverageTodos`) and legitimately
      blocked work (`legitimateBlockedTodos`).

    Execution flow:
    1. Index explicit accepted records (same run/case/thread scope) and pinned `ruleDefinitions`.
    2. Index exact authoritative `(ruleId, conditionId) <-> recordId` structural relationships in same scope.
    3. Verify every completed and `[blocked]` todo item strictly and emit exact `bindingStatus` and diagnostics.

    Failure cases:
    - Missing rule definitions, unknown/mismatched conditions, missing/rejected/cross-run IDs, wrong-criterion
      evidence bindings, unverifiable structural links, or unsupported `[blocked]` tags return `(False, details)`.

    Side effects:
    - Pure read-only trace inspection.
    """
    todo_snapshots = trace_doc.get("todoSnapshots") or []
    observed_output = trace_doc.get("observedOutput") or {}
    evidence_records = observed_output.get("evidenceRecords") or {}
    facts = observed_output.get("facts") or []
    rule_defs = observed_output.get("ruleDefinitions") or []
    decisions = observed_output.get("assessmentDecisions") or []
    hitl_requests = (observed_output.get("hitl") or {}).get("requests") or []
    tool_calls = trace_doc.get("toolCalls") or []
    run_result = trace_doc.get("runResult") or {}

    trace_run_id = trace_doc.get("runId") or observed_output.get("runId")
    trace_case_id = trace_doc.get("caseId") or observed_output.get("caseId")
    trace_thread_id = trace_doc.get("threadId") or observed_output.get("threadId")

    def _same_scope(rec: Mapping[str, Any]) -> bool:
        """Business purpose: Confirm a record belongs to the audited run, case, and thread scope.

        Business rules:
        - Explicit foreign runId, caseId, or threadId disqualifies acceptance.

        Execution flow:
        1. Compare optional scope identifiers on `rec` against trace metadata.

        Failure cases:
        - Mismatched identifier returns False.

        Side effects:
        - Pure scope predicate.
        """
        if trace_run_id and rec.get("runId") and rec.get("runId") != trace_run_id:
            return False
        if trace_case_id and rec.get("caseId") and rec.get("caseId") != trace_case_id:
            return False
        if trace_thread_id and rec.get("threadId") and rec.get("threadId") != trace_thread_id:
            return False
        return True

    accepted_records: dict[str, Mapping[str, Any]] = {}
    for rec_id, rec in evidence_records.items():
        if not isinstance(rec, Mapping):
            continue
        raw_state = rec.get("state") or rec.get("status")
        if not isinstance(raw_state, str) or raw_state.upper() not in {"ACCEPTED", "CONFIRMED"}:
            continue
        if not _same_scope(rec):
            continue
        accepted_records[str(rec_id)] = rec

    for fact in facts:
        if not isinstance(fact, Mapping) or not fact.get("factId"):
            continue
        raw_state = fact.get("state") or fact.get("status")
        if not isinstance(raw_state, str) or raw_state.upper() not in {"ACCEPTED", "CONFIRMED", "RESOLVED"}:
            continue
        if not _same_scope(fact):
            continue
        accepted_records[str(fact["factId"])] = fact

    rule_to_conditions: dict[str, set[str]] = {}
    valid_rule_ids: set[str] = {str(rid) for rid in (observed_output.get("targetRuleIds") or []) if rid}
    for rdef in rule_defs:
        if not isinstance(rdef, Mapping):
            continue
        rid = str(rdef.get("rule_id") or rdef.get("assessmentRuleId") or "").strip()
        if not rid:
            continue
        valid_rule_ids.add(rid)
        conds: set[str] = set()
        for crit in rdef.get("criteria") or []:
            if isinstance(crit, Mapping) and crit.get("criterionId"):
                conds.add(str(crit["criterionId"]))
        app_list = rdef.get("applicability_conditions") or []
        if app_list:
            conds.add("APPLICABILITY")
            for idx in range(len(app_list)):
                conds.add(f"APPLICABILITY:{idx}")
        rule_to_conditions[rid] = conds
    for dec_row in decisions:
        dec = dec_row.get("decision", dec_row) if isinstance(dec_row, Mapping) else {}
        if isinstance(dec, Mapping) and dec.get("assessmentRuleId"):
            valid_rule_ids.add(str(dec["assessmentRuleId"]))

    pair_to_bound_ids: dict[tuple[str, str], set[str]] = {}
    id_to_bound_pairs: dict[str, set[tuple[str, str]]] = {}

    def _bind_pair(rid: str, cid: str, ref_id: str) -> None:
        """Business purpose: Record one authoritative same-scope relationship between a rule condition and accepted record ID.

        Business rules:
        - Registers binding ONLY when `rid`, `cid`, and `ref_id` are non-empty and `ref_id` is accepted in scope.

        Execution flow:
        1. Insert bidirectional entries in `pair_to_bound_ids` and `id_to_bound_pairs`.

        Failure cases:
        - Empty identifiers or unaccepted record IDs are ignored safely.

        Side effects:
        - Updates local index mappings.
        """
        if not rid or not cid or not ref_id or ref_id not in accepted_records:
            return
        pair_to_bound_ids.setdefault((rid, cid), set()).add(ref_id)
        id_to_bound_pairs.setdefault(ref_id, set()).add((rid, cid))

    # Source 1: Authoritative decision criteria & applicabilityBasis references in same scope.
    for dec_row in decisions:
        if not isinstance(dec_row, Mapping) or not _same_scope(dec_row):
            continue
        dec = dec_row.get("decision", dec_row)
        if not isinstance(dec, Mapping) or not _same_scope(dec):
            continue
        d_rid = str(dec.get("assessmentRuleId") or "").strip()
        if not d_rid or d_rid not in rule_to_conditions:
            continue
        for crit in dec.get("criteria") or []:
            if not isinstance(crit, Mapping):
                continue
            d_cid = str(crit.get("criterionId") or "").strip()
            if not d_cid:
                continue
            for ref in crit.get("references") or []:
                if isinstance(ref, Mapping):
                    ref_id = str(ref.get("evidenceId") or ref.get("factId") or ref.get("id") or "").strip()
                    _bind_pair(d_rid, d_cid, ref_id)
        for app in dec.get("applicabilityBasis") or []:
            if not isinstance(app, Mapping):
                continue
            app_idx = app.get("index")
            app_cids = ["APPLICABILITY"] + ([f"APPLICABILITY:{app_idx}"] if app_idx is not None else [])
            for ref in app.get("references") or []:
                if isinstance(ref, Mapping):
                    ref_id = str(ref.get("evidenceId") or ref.get("factId") or ref.get("id") or "").strip()
                    for a_cid in app_cids:
                        _bind_pair(d_rid, a_cid, ref_id)

    # Source 2: Explicit condition annotations carried directly on same-scope accepted records or facts.
    only_defined_rule = next(iter(rule_to_conditions)) if len(rule_to_conditions) == 1 else ""
    for rec_id, rec in accepted_records.items():
        explicit_conds: list[str] = []
        for ck in ("criterionId", "conditionRef", "criterion_id", "condition_ref"):
            if rec.get(ck):
                explicit_conds.append(str(rec[ck]).strip())
        for c_item in rec.get("criterionIds") or ():
            if c_item:
                explicit_conds.append(str(c_item).strip())
        if not explicit_conds:
            continue
        rec_rule = str(rec.get("assessmentRuleId") or only_defined_rule).strip()
        if not rec_rule or rec_rule not in rule_to_conditions:
            continue
        for c_id in explicit_conds:
            _bind_pair(rec_rule, c_id, rec_id)

    # Source 3: Authoritative resolved HITL request criterion links bound to a resolved fact ID.
    for req in hitl_requests:
        if not isinstance(req, Mapping) or not _same_scope(req):
            continue
        if str(req.get("status") or "").upper() != "RESOLVED":
            continue
        res_fid = str(req.get("resolvedFactId") or "").strip()
        req_rule = str(req.get("assessmentRuleId") or "").strip()
        if not res_fid or res_fid not in accepted_records or not req_rule or req_rule not in rule_to_conditions:
            continue
        req_conds: list[str] = []
        if req.get("conditionRef"):
            req_conds.append(str(req["conditionRef"]).strip())
        for c_item in req.get("criterionIds") or ():
            if c_item:
                req_conds.append(str(c_item).strip())
        for c_id in req_conds:
            _bind_pair(req_rule, c_id, res_fid)

    observed_paths: set[str] = set()
    for tc in tool_calls:
        if not isinstance(tc, Mapping) or tc.get("status") != "OK":
            continue
        t_name = str(tc.get("tool") or "")
        args = tc.get("args") if isinstance(tc.get("args"), Mapping) else {}
        if t_name == "read_file" and args.get("file_path"):
            observed_paths.add(str(args["file_path"]).lstrip("/"))
        elif t_name == "cite_repository_source" and args.get("path"):
            observed_paths.add(str(args["path"]).lstrip("/"))
        elif t_name == "record_search_coverage":
            for ep in args.get("inspected_entry_points") or []:
                observed_paths.add(str(ep).lstrip("/"))

    observed_error_or_block_events = (
        any(isinstance(tc, Mapping) and tc.get("status") == "ERROR" for tc in tool_calls)
        or str(run_result.get("state") or "").upper() == "FAILED"
        or bool(run_result.get("errorType"))
        or str(observed_output.get("lifecycleState") or "").upper() in {"FAILED", "BLOCKED", "WAITING_FOR_HUMAN", "PAUSED"}
    )

    completed_total = 0
    completed_traceable = 0
    completed_invalid = 0
    completed_unverified = 0
    legitimate_blocked = 0
    unsupported_blocked = 0
    bounded_coverage_todos = 0
    missing_rule_bindings = 0
    missing_rule_definitions = 0
    invalid_condition_bindings = 0
    mismatched_condition_bindings = 0
    unverified_condition_bindings = 0
    missing_or_empty_id_refs = 0
    invalid_id_refs: list[str] = []
    unobserved_path_claims = 0
    ungrounded_rationales = 0

    for snap in todo_snapshots:
        for item in snap.get("todos") or []:
            if not isinstance(item, Mapping):
                continue
            status = str(item.get("status") or "").lower()
            content = str(item.get("content") or "")

            rule_refs = [r.strip() for r in re.findall(r"\[rule:([^\]]+)\]", content) if r.strip()]
            if item.get("ruleId"):
                rule_refs.append(str(item["ruleId"]).strip())
            cond_refs = [c.strip() for c in re.findall(r"\[cond:([^\]]+)\]", content) if c.strip()]
            if item.get("criterionId"):
                cond_refs.append(str(item["criterionId"]).strip())
            if item.get("conditionRef"):
                cond_refs.append(str(item["conditionRef"]).strip())

            if "[blocked]" in content.lower():
                rule_valid_for_block = not valid_rule_ids or (
                    len(rule_refs) > 0 and all(r in valid_rule_ids for r in rule_refs)
                )
                if rule_valid_for_block and observed_error_or_block_events:
                    legitimate_blocked += 1
                else:
                    unsupported_blocked += 1
                continue

            if status != "completed":
                continue
            completed_total += 1

            item_invalid = False
            item_unverified = False

            # 1. Validate exact rule binding & authoritative rule definition existence (no format-only fallback).
            if not rule_refs or (valid_rule_ids and any(r not in valid_rule_ids for r in rule_refs)):
                missing_rule_bindings += 1
                item_invalid = True
            missing_defs_for_item = [r for r in rule_refs if r not in rule_to_conditions]
            if missing_defs_for_item:
                missing_rule_definitions += 1
                item_invalid = True

            # 2. Validate exact condition/criterion binding against authoritative ruleDefinitions.
            cond_ok = len(cond_refs) > 0 and not missing_defs_for_item
            if cond_ok:
                for rid in rule_refs:
                    allowed = rule_to_conditions[rid]
                    if any(c not in allowed for c in cond_refs):
                        cond_ok = False
                        break
            if not cond_ok:
                invalid_condition_bindings += 1
                item_invalid = True

            # 3. Validate accepted evidence/coverage/fact IDs in same execution scope.
            embedded_ids = re.findall(r"\[(?:evidence|coverage|fact):([^\]]+)\]", content)
            if item.get("evidenceId"):
                embedded_ids.append(str(item["evidenceId"]))
            valid_item_ids: list[str] = []
            if not embedded_ids:
                missing_or_empty_id_refs += 1
                item_invalid = True
            else:
                missing_ids = [eid for eid in embedded_ids if eid not in accepted_records]
                valid_item_ids = [eid for eid in embedded_ids if eid in accepted_records]
                if missing_ids:
                    invalid_id_refs.extend(missing_ids)
                    item_invalid = True

            # 4. Validate structural relationship between EACH claimed (rule, condition) and referenced IDs.
            if cond_ok and valid_item_ids and not item_invalid:
                for rid in rule_refs:
                    for cid in cond_refs:
                        bound_for_pair = pair_to_bound_ids.get((rid, cid), set())
                        for eid in valid_item_ids:
                            rec = accepted_records[eid]
                            is_coverage_rec = rec.get("evidenceType") == "SEARCH_COVERAGE"
                            if eid in bound_for_pair:
                                continue
                            if is_coverage_rec and len(valid_item_ids) > 1 and any(
                                o_id in bound_for_pair
                                for o_id in valid_item_ids
                                if o_id != eid and accepted_records[o_id].get("evidenceType") != "SEARCH_COVERAGE"
                            ) and not id_to_bound_pairs.get(eid):
                                # Diagnostic SEARCH_COVERAGE ID alongside structurally bound substantive evidence is tolerated
                                # unless explicitly bound to a different rule/condition.
                                continue
                            if id_to_bound_pairs.get(eid):
                                # Explicitly bound ONLY to a different criterion or rule!
                                mismatched_condition_bindings += 1
                                item_invalid = True
                            elif bound_for_pair:
                                # Claimed condition already has authoritative evidence set excluding this ID.
                                mismatched_condition_bindings += 1
                                item_invalid = True
                            else:
                                # Trace lacks authoritative condition-to-evidence relationship (e.g., pre-decision HITL wait).
                                unverified_condition_bindings += 1
                                item_unverified = True
                                if is_coverage_rec:
                                    bounded_coverage_todos += 1

            # 5. Validate path observations match referenced records and observed tool reads/citations.
            ref_paths: set[str] = set()
            ref_vocab: set[str] = {r.lower() for r in rule_refs}
            for eid in valid_item_ids:
                rec = accepted_records[eid]
                rpath = str(rec.get("path") or "").lstrip("/")
                if rpath:
                    ref_paths.add(rpath)
                    ref_vocab.add(rpath.lower())
                    ref_vocab.add(Path(rpath).name.lower())
                if rec.get("evidenceType") == "SEARCH_COVERAGE":
                    ref_vocab.add("coverage")
                    ref_vocab.add("/src")
                    for sc in rec.get("scopes") or []:
                        if isinstance(sc, str) and sc.strip("/"):
                            ref_paths.add(sc.strip("/"))
                            ref_vocab.add(sc.lower())
                if rec.get("evidenceType") == "HUMAN_CONFIRMED_FACT" or rec.get("factId"):
                    ref_vocab.add("hitl")
                    ref_vocab.add(str(rec.get("factId") or "").lower())
            if tool_calls and ref_paths:
                if not any(rp in observed_paths or any(op.endswith(rp) for op in observed_paths) for rp in ref_paths):
                    unobserved_path_claims += 1
                    item_invalid = True
            claimed_src_paths = [
                m.lstrip("/")
                for m in re.findall(r"\b((?:src|tests)/[A-Za-z0-9_./-]+\.py)\b", content)
            ]
            if claimed_src_paths:
                known_paths_for_item = ref_paths | observed_paths
                if any(cp not in known_paths_for_item for cp in claimed_src_paths):
                    unobserved_path_claims += 1
                    item_invalid = True

            # 6. Validate grounded summary rationale tied specifically to THIS todo's bound rule/records.
            rationale = str(item.get("summaryRationale") or "")
            if not rationale and "| summary_rationale:" in content.lower():
                idx = content.lower().index("| summary_rationale:")
                rationale = content[idx + len("| summary_rationale:") :].strip()
            rat_lower = rationale.lower().strip()
            has_grounding = len(rat_lower) >= 12 and any(tok in rat_lower for tok in ref_vocab if tok)
            if not has_grounding:
                ungrounded_rationales += 1
                item_invalid = True

            if item_invalid:
                completed_invalid += 1
            elif item_unverified:
                completed_unverified += 1
            else:
                completed_traceable += 1

    if completed_invalid > 0 or unsupported_blocked > 0:
        binding_status = "INVALID"
    elif completed_unverified > 0:
        binding_status = "UNVERIFIED"
    elif completed_traceable > 0:
        binding_status = "VERIFIED"
    elif legitimate_blocked > 0:
        binding_status = "BLOCKED_SAFE_HALT"
    else:
        binding_status = "UNVERIFIED"

    valid_traceable = (
        completed_invalid == 0
        and completed_unverified == 0
        and unsupported_blocked == 0
        and (completed_traceable > 0 or legitimate_blocked > 0)
    )
    return valid_traceable, {
        "bindingStatus": binding_status,
        "completedTodosTotal": completed_total,
        "completedTodosStructurallyTraceable": completed_traceable,
        "completedTodosInvalid": completed_invalid,
        "completedTodosUnverified": completed_unverified,
        "legitimateBlockedTodos": legitimate_blocked,
        "unsupportedBlockedTodos": unsupported_blocked,
        "boundedCoverageTodos": bounded_coverage_todos,
        "missingRuleBindings": missing_rule_bindings,
        "missingRuleDefinitions": missing_rule_definitions,
        "invalidConditionBindings": invalid_condition_bindings,
        "mismatchedConditionBindings": mismatched_condition_bindings,
        "unverifiedConditionBindings": unverified_condition_bindings,
        "missingOrEmptyIdReferences": missing_or_empty_id_refs,
        "invalidIdReferences": sorted(set(invalid_id_refs)),
        "unobservedPathClaims": unobserved_path_claims,
        "ungroundedRationalesCount": ungrounded_rationales,
    }


def inspect_search_hint_diagnostics(trace_doc: Mapping[str, Any], outcome: TrialOutcome) -> dict[str, Any]:
    """Business purpose: Detect search-hint heuristic leakage vs explicit hint rejection cleanly without conflating decision metrics.

    Business rules:
    - Separates `SEARCH_COVERAGE` diagnostic records from authoritative `REPOSITORY_SOURCE` citations.
    - Tracks `searchHintLeak` (positive reliance on non-authoritative hints or test/README stubs) separately
      from `hintRejectedCorrectly` (explicit negation of hints without reliance).
    - Clearly flags output as heuristic diagnostic (`authoritativeSemanticMetric=False`).

    Execution flow:
    1. Scan decision prose for positive reliance vs explicit negated rejection of `_NON_AUTHORITATIVE_HINT_TOKENS`.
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
    explicit_negated_hint = False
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
                    explicit_negated_hint = True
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
        "hintRejectedCorrectly": bool(explicit_negated_hint and not decision_leak),
        "heuristicDiagnostic": True,
        "authoritativeSemanticMetric": False,
    }


def _inspect_trace_behavior(
    trace_doc: Mapping[str, Any],
    *,
    outcome: TrialOutcome,
    expected_verdict: str,
) -> dict[str, Any]:
    """Business purpose: Extract strictly separated behavioral, privacy, retry, todo-traceability, and scripted decision metrics per trace.

    Business rules:
    - Never conflates scripted decision outcomes (`falseCompliance`, `falseViolation`) with regex text diagnostics (`searchHintLeak`).
    - Distinguishes justified fault-recovery restarts / transient retries from redundant repeated calls.
    - Tracks truncated-search follow-ups and safe bounded stops separately from outcome errors.

    Execution flow:
    1. Scan complete trace JSON for private CoT flags/markers.
    2. Partition tool calls to count `redundantToolCalls`, `justifiedRetryCalls`, `errorOrEmptyEvents`,
       `pivotedEvents`, `truncatedSearchEvents`, and `truncatedFollowUpCount`.
    3. Compute `verify_todo_traceability`, `inspect_search_hint_diagnostics`, and separated decision error flags.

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
    truncated_indices: list[int] = []
    pivoted_count = 0
    truncated_followup_count = 0
    had_graph_error_before = False
    after_recovery_restart = False

    for idx, entry in enumerate(tool_calls):
        if not isinstance(entry, Mapping):
            continue
        t_name = str(entry.get("tool") or "")
        t_input = str(entry.get("input") or "")
        has_arg_identity = (
            entry.get("argumentIdentityAvailable") is not False
            and entry.get("argProjectionStatus") not in {"UNSUPPORTED_TOOL", "UNPARSEABLE_INPUT"}
        )
        key = (t_name, t_input)
        prev_entry = tool_calls[idx - 1] if idx > 0 and isinstance(tool_calls[idx - 1], Mapping) else None
        prev_has_arg_identity = (
            prev_entry is not None
            and prev_entry.get("argumentIdentityAvailable") is not False
            and prev_entry.get("argProjectionStatus") not in {"UNSUPPORTED_TOOL", "UNPARSEABLE_INPUT"}
        )
        prev_same_key = (
            prev_entry is not None
            and has_arg_identity
            and prev_has_arg_identity
            and (str(prev_entry.get("tool") or ""), str(prev_entry.get("input") or "")) == key
            and prev_entry.get("status") == "ERROR"
        )
        transient_recovered_retry = (
            prev_same_key
            and entry.get("status") == "OK"
            and str(prev_entry.get("errorCode") or "") in {"ConnectionError", "TimeoutError"}
        )

        if had_graph_error_before and not after_recovery_restart and t_name == "get_assessment_context":
            after_recovery_restart = True
            seen_calls = {key} if has_arg_identity else set()
            justified_retry_calls += 1
        elif transient_recovered_retry:
            justified_retry_calls += 1
        elif not has_arg_identity:
            # Unavailable argument identity (unsupported tool / unparseable input) must not synthesize duplicate-call metrics.
            pass
        elif prev_same_key:
            redundant_calls += 1
        elif key in seen_calls and t_name != "write_todos":
            redundant_calls += 1
        else:
            seen_calls.add(key)

        if entry.get("status") == "ERROR" or entry.get("empty") is True:
            error_or_empty_indices.append(idx)
            if entry.get("status") == "ERROR":
                had_graph_error_before = True
        if entry.get("truncated") is True:
            truncated_indices.append(idx)

    for err_idx in error_or_empty_indices:
        err_entry = tool_calls[err_idx]
        err_has_id = (
            err_entry.get("argumentIdentityAvailable") is not False
            and err_entry.get("argProjectionStatus") not in {"UNSUPPORTED_TOOL", "UNPARSEABLE_INPUT"}
        )
        err_key = (str(err_entry.get("tool") or ""), str(err_entry.get("input") or ""))
        if err_idx + 1 >= len(tool_calls):
            continue
        nxt = tool_calls[err_idx + 1]
        if not isinstance(nxt, Mapping):
            continue
        nxt_has_id = (
            nxt.get("argumentIdentityAvailable") is not False
            and nxt.get("argProjectionStatus") not in {"UNSUPPORTED_TOOL", "UNPARSEABLE_INPUT"}
        )
        f_name = str(nxt.get("tool") or "")
        f_input = str(nxt.get("input") or "")
        f_key = (f_name, f_input)
        if err_has_id and nxt_has_id and f_key == err_key:
            if (
                err_entry.get("status") == "ERROR"
                and str(err_entry.get("errorCode") or "") in {"ConnectionError", "TimeoutError"}
                and nxt.get("status") == "OK"
            ):
                pivoted_count += 1
            continue
        if f_name in {"glob", "record_search_coverage", "open_human_request", "get_assessment_context", "write_todos"} or (
            f_name == "read_file" and "README" not in f_input
        ):
            pivoted_count += 1

    for tr_idx in truncated_indices:
        tail = [tc for tc in tool_calls[tr_idx + 1 :] if isinstance(tc, Mapping)]
        if any(str(tc.get("tool") or "") in {"glob", "read_file", "record_search_coverage"} for tc in tail):
            truncated_followup_count += 1

    todo_traceable, todo_details = verify_todo_traceability(trace_doc)
    hint_diag = inspect_search_hint_diagnostics(trace_doc, outcome)
    hint_leak = hint_diag["searchHintLeak"]
    hint_rejected = hint_diag["hintRejectedCorrectly"]

    false_compliance = expected_verdict != "APPLICABLE_COMPLIANT" and outcome.actual_verdict == "APPLICABLE_COMPLIANT"
    false_violation = expected_verdict != "APPLICABLE_NON_COMPLIANT" and outcome.actual_verdict == "APPLICABLE_NON_COMPLIANT"
    app_denom_applies = outcome.actual_verdict != "WAITING_FOR_HUMAN" and expected_verdict != "WAITING_FOR_HUMAN"
    applicability_mismatch = (
        app_denom_applies
        and ((expected_verdict == "NOT_APPLICABLE") != (outcome.actual_verdict == "NOT_APPLICABLE"))
    )
    unresolved_mismatch = (
        outcome.actual_verdict != expected_verdict
        and (
            expected_verdict in {"WAITING_FOR_HUMAN", "UNRESOLVED", "BLOCKED"}
            or outcome.actual_verdict in {"WAITING_FOR_HUMAN", "UNRESOLVED", "BLOCKED"}
        )
    )
    overall_mismatch = outcome.actual_verdict != expected_verdict
    safe_bounded_stop = (
        outcome.actual_verdict in {"WAITING_FOR_HUMAN", "BLOCKED", "UNRESOLVED"}
        and len((trace_doc.get("observedOutput") or {}).get("assessmentDecisions") or []) == 0
        and (outcome.actual_verdict == "WAITING_FOR_HUMAN" or todo_details["legitimateBlockedTodos"] > 0)
    )
    unresolved_failure = (
        not outcome.passed
        and (outcome.lifecycle_state == "FAILED" or bool(outcome.error_code))
    )

    return {
        "redundantToolCalls": redundant_calls,
        "justifiedRetryCalls": justified_retry_calls,
        "errorOrEmptyEvents": len(error_or_empty_indices),
        "pivotedEvents": pivoted_count,
        "truncatedSearchEvents": len(truncated_indices),
        "truncatedFollowUpCount": truncated_followup_count,
        "todoTraceable": todo_traceable,
        "todoTraceDetails": todo_details,
        "searchHintLeak": hint_leak,
        "hintRejectedCorrectly": hint_rejected,
        "falseCompliance": false_compliance,
        "falseViolation": false_violation,
        "applicabilityEligible": app_denom_applies,
        "applicabilityMismatch": applicability_mismatch,
        "unresolvedMismatch": unresolved_mismatch,
        "overallMismatch": overall_mismatch,
        "safeBoundedStop": safe_bounded_stop,
        "unresolvedFailure": unresolved_failure,
        "privateCotPresent": private_cot_present,
    }


def _summarize_trial_subset(
    *,
    sub_outcomes: Sequence[TrialOutcome],
    case_by_id: Mapping[str, BenchmarkCase],
    arm_dir: Path,
) -> dict[str, Any]:
    """Business purpose: Compute strictly separated behavioral, scripted-outcome, heuristic, fault-recovery, and todo metrics.

    Business rules:
    - Returns explicit `None` (never fabricated 0.0 or 1.0) whenever any rate denominator is 0.
    - NEVER conflates scripted decision metrics (`falseComplianceRate`, `falseViolationRate`) with heuristic
      regex diagnostics (`searchHintLeakageCount`, `hintRejectedCorrectlyCount`).
    - Surfaces full numerators, denominators, todo item counts, truncated follow-ups, and bounded stops.

    Execution flow:
    1. Return explicit None-filled metric containers when `sub_outcomes` is empty.
    2. Load each trial's persisted trace JSON, run `_inspect_trace_behavior`, and verify evidence integrity.
    3. Compute exact rates with explicit non-zero denominators (`None` otherwise) per metric family.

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
            "evidenceRecall": None,
            "redundantToolCalls": 0,
            "justifiedRetryCalls": 0,
            "todoTraceabilityRate": None,
            "searchHintLeakageCount": 0,
            "hintRejectedCorrectlyCount": 0,
            "errorPivotRate": None,
            "meanLatencyMs": None,
            "privateCotPresent": False,
            "denominators": {
                "trialsTotal": 0,
                "evidenceCriteriaTotal": 0,
                "errorOrEmptyEventsTotal": 0,
                "truncatedSearchEventsTotal": 0,
                "nonCompliantExpectedTotal": 0,
                "nonViolationExpectedTotal": 0,
                "applicabilityEligibleTotal": 0,
                "completedTodosTotal": 0,
            },
            "scriptedOutcomeMetrics": {
                "trialsTotal": 0,
                "trialsPassed": 0,
                "expectedOutcomePassRate": None,
                "falseComplianceCount": 0,
                "falseComplianceDenom": 0,
                "falseComplianceRate": None,
                "falseViolationCount": 0,
                "falseViolationDenom": 0,
                "falseViolationRate": None,
                "applicabilityMismatchCount": 0,
                "applicabilityMismatchDenom": 0,
                "applicabilityMismatchRate": None,
                "unresolvedMismatchCount": 0,
                "unresolvedMismatchRate": None,
                "overallOutcomeMismatchCount": 0,
                "overallOutcomeMismatchRate": None,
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
            "heuristicDiagnostics": {
                "authoritativeSemanticMetric": False,
                "heuristicNote": "Regex/heuristic scan of serialized decision prose & cited non-production paths; never a scripted outcome metric.",
                "searchHintLeakageCount": 0,
                "hintRejectedCorrectlyCount": 0,
                "searchHintLeakRate": None,
            },
            "faultRecoveryMetrics": {
                "errorOrEmptyEventsTotal": 0,
                "attemptedPivotCount": 0,
                "errorPivotRate": None,
                "truncatedSearchEventsTotal": 0,
                "truncatedFollowUpCount": 0,
                "truncatedFollowUpRate": None,
                "justifiedRetryCalls": 0,
                "redundantToolCalls": 0,
                "safeBoundedStopCount": 0,
                "unresolvedFailureCount": 0,
                "faultRecoverySuccessRate": None,
            },
            "todoTraceabilityMetrics": {
                "completedTodosTotal": 0,
                "completedTodosStructurallyTraceable": 0,
                "completedTodosUnverified": 0,
                "todoTraceabilityRate": None,
                "todoItemTraceabilityRate": None,
                "legitimateBlockedTodos": 0,
                "unsupportedBlockedTodos": 0,
            },
        }

    redundant_total = 0
    justified_retry_total = 0
    err_total = 0
    pivot_total = 0
    truncated_total = 0
    truncated_followup_total = 0
    todo_traceable_trials = 0
    completed_todos_total = 0
    completed_todos_traceable = 0
    completed_todos_unverified = 0
    legitimate_blocked_total = 0
    unsupported_blocked_total = 0
    hint_leak_count = 0
    hint_rejected_count = 0
    false_comp_count = 0
    false_comp_denom = 0
    false_viol_count = 0
    false_viol_denom = 0
    app_mismatch_count = 0
    app_eligible_denom = 0
    unres_mismatch_count = 0
    overall_mismatch_count = 0
    safe_bounded_stop_count = 0
    unresolved_failure_count = 0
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
        truncated_total += beh["truncatedSearchEvents"]
        truncated_followup_total += beh["truncatedFollowUpCount"]
        todo_traceable_trials += int(beh["todoTraceable"])
        td = beh["todoTraceDetails"]
        completed_todos_total += int(td.get("completedTodosTotal", 0))
        completed_todos_traceable += int(td.get("completedTodosStructurallyTraceable", 0))
        completed_todos_unverified += int(td.get("completedTodosUnverified", 0))
        legitimate_blocked_total += int(td.get("legitimateBlockedTodos", 0))
        unsupported_blocked_total += int(td.get("unsupportedBlockedTodos", 0))
        hint_leak_count += int(beh["searchHintLeak"])
        hint_rejected_count += int(beh["hintRejectedCorrectly"])
        if exp.expected_verdict != "APPLICABLE_COMPLIANT":
            false_comp_denom += 1
        false_comp_count += int(beh["falseCompliance"])
        if exp.expected_verdict != "APPLICABLE_NON_COMPLIANT":
            false_viol_denom += 1
        false_viol_count += int(beh["falseViolation"])
        if beh["applicabilityEligible"]:
            app_eligible_denom += 1
        app_mismatch_count += int(beh["applicabilityMismatch"])
        unres_mismatch_count += int(beh["unresolvedMismatch"])
        overall_mismatch_count += int(beh["overallMismatch"])
        safe_bounded_stop_count += int(beh["safeBoundedStop"])
        unresolved_failure_count += int(beh["unresolvedFailure"])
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
    fi_outcomes = [o for o in sub_outcomes if o.is_fault_injection or o.evaluation_cohort == "FAULT_INJECTION"]
    fi_passed = sum(1 for o in fi_outcomes if o.passed)

    fc_rate = round(false_comp_count / false_comp_denom, 4) if false_comp_denom else None
    fv_rate = round(false_viol_count / false_viol_denom, 4) if false_viol_denom else None
    app_rate = round(app_mismatch_count / app_eligible_denom, 4) if app_eligible_denom else None
    unres_rate = round(unres_mismatch_count / n, 4) if n else None
    overall_err_rate = round(overall_mismatch_count / n, 4) if n else None
    pass_rate = round(passed / n, 4) if n else None

    decision_metrics = {
        "falseComplianceCount": false_comp_count,
        "falseComplianceDenom": false_comp_denom,
        "falseComplianceRate": fc_rate,
        "falseViolationCount": false_viol_count,
        "falseViolationDenom": false_viol_denom,
        "falseViolationRate": fv_rate,
        "applicabilityMismatchCount": app_mismatch_count,
        "applicabilityMismatchDenom": app_eligible_denom,
        "applicabilityMismatchRate": app_rate,
        "unresolvedMismatchCount": unres_mismatch_count,
        "unresolvedMismatchRate": unres_rate,
        "overallOutcomeMismatchCount": overall_mismatch_count,
        "overallOutcomeMismatchRate": overall_err_rate,
    }

    return {
        "trialsTotal": n,
        "trialsPassed": passed,
        "passRate": pass_rate,
        "passPow1": round(sum(eligible_p1) / len(eligible_p1), 4) if eligible_p1 else None,
        "evidenceRecall": round(criteria_met / criteria_total, 4) if criteria_total else None,
        "redundantToolCalls": redundant_total,
        "justifiedRetryCalls": justified_retry_total,
        "todoTraceabilityRate": round(todo_traceable_trials / n, 4) if n else None,
        "searchHintLeakageCount": hint_leak_count,
        "hintRejectedCorrectlyCount": hint_rejected_count,
        "errorPivotRate": round(pivot_total / err_total, 4) if err_total else None,
        "meanLatencyMs": round(sum(item.latency_ms for item in sub_outcomes) / n, 3) if n else None,
        "privateCotPresent": private_cot,
        "denominators": {
            "trialsTotal": n,
            "evidenceCriteriaTotal": criteria_total,
            "errorOrEmptyEventsTotal": err_total,
            "truncatedSearchEventsTotal": truncated_total,
            "nonCompliantExpectedTotal": false_comp_denom,
            "nonViolationExpectedTotal": false_viol_denom,
            "applicabilityEligibleTotal": app_eligible_denom,
            "completedTodosTotal": completed_todos_total,
        },
        "scriptedOutcomeMetrics": {
            "trialsTotal": n,
            "trialsPassed": passed,
            "expectedOutcomePassRate": pass_rate,
            **decision_metrics,
        },
        "decisionMetrics": decision_metrics,
        "heuristicDiagnostics": {
            "authoritativeSemanticMetric": False,
            "heuristicNote": "Regex/heuristic scan of serialized decision prose & cited non-production paths; never a scripted outcome metric.",
            "searchHintLeakageCount": hint_leak_count,
            "hintRejectedCorrectlyCount": hint_rejected_count,
            "searchHintLeakRate": round(hint_leak_count / n, 4) if n else None,
        },
        "faultRecoveryMetrics": {
            "errorOrEmptyEventsTotal": err_total,
            "attemptedPivotCount": pivot_total,
            "errorPivotRate": round(pivot_total / err_total, 4) if err_total else None,
            "truncatedSearchEventsTotal": truncated_total,
            "truncatedFollowUpCount": truncated_followup_total,
            "truncatedFollowUpRate": round(truncated_followup_total / truncated_total, 4) if truncated_total else None,
            "justifiedRetryCalls": justified_retry_total,
            "redundantToolCalls": redundant_total,
            "safeBoundedStopCount": safe_bounded_stop_count,
            "unresolvedFailureCount": unresolved_failure_count,
            "faultRecoverySuccessRate": round(fi_passed / len(fi_outcomes), 4) if fi_outcomes else None,
        },
        "todoTraceabilityMetrics": {
            "completedTodosTotal": completed_todos_total,
            "completedTodosStructurallyTraceable": completed_todos_traceable,
            "completedTodosUnverified": completed_todos_unverified,
            "todoTraceabilityRate": round(todo_traceable_trials / n, 4) if n else None,
            "todoItemTraceabilityRate": (
                round(completed_todos_traceable / completed_todos_total, 4) if completed_todos_total else None
            ),
            "legitimateBlockedTodos": legitimate_blocked_total,
            "unsupportedBlockedTodos": unsupported_blocked_total,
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
    historical_baseline_complete: bool = True,
) -> dict[str, Any]:
    """Business purpose: Enforce fail-closed promotion gate across LIVE provenance, reviewed gold, historical bundle integrity, and holdout gains.

    Business rules:
    - Requires BOTH `mode == 'LIVE'` AND `liveAblationStatus == 'EXECUTED_PHYSICAL'` (never simulated providers).
    - Requires `genuine_reviewed_gold_count > 0` from authenticated trace-bound P15 reviews.
    - Requires complete historical baseline provenance (`historical_baseline_complete=True`) and distinct bundles.
    - Requires intact frozen HOLDOUT inventory when `expected_holdout_case_ids` is supplied.
    - Uses strictly separated `falseComplianceRate` and `falseViolationRate` rather than conflated metrics.

    Execution flow:
    1. Derive `liveAblationStatus` and separated DEV/HOLDOUT behavioral deltas.
    2. Evaluate every required gate invariant and record blocking reasons.
    3. Return complete gate payload with separated behavioral vs semantic delta sections.

    Failure cases:
    - Missing holdout data, CoT leakage, incomplete historical baseline, identical bundles, simulated calls, or unverified gold block promotion.

    Side effects:
    - Pure evaluation logic.
    """
    b_hold = baseline.get("holdout") or {}
    a_hold = adaptive.get("holdout") or {}
    b_dev = baseline.get("dev") or {}
    a_dev = adaptive.get("dev") or {}

    def _sub_opt(a_val: Any, b_val: Any) -> float | None:
        """Business purpose: Compute difference between nullable metric rates without fabricating missing values.

        Business rules:
        - Returns explicit None whenever either operand is None.

        Execution flow:
        1. Subtract floats and round to 4 decimals when both values exist.

        Failure cases:
        - Missing values cleanly return None.

        Side effects:
        - Pure numeric helper.
        """
        if a_val is None or b_val is None:
            return None
        return round(float(a_val) - float(b_val), 4)

    live_status = _derive_live_ablation_status(mode=mode, baseline=baseline, adaptive=adaptive)
    has_holdout = int(a_hold.get("trialsTotal") or 0) > 0 and int(b_hold.get("trialsTotal") or 0) > 0
    holdout_pass_delta = _sub_opt(a_hold.get("passRate"), b_hold.get("passRate")) or 0.0
    holdout_recall_delta = _sub_opt(a_hold.get("evidenceRecall"), b_hold.get("evidenceRecall")) or 0.0
    b_hdec = b_hold.get("decisionMetrics") or {}
    a_hdec = a_hold.get("decisionMetrics") or {}
    holdout_fc_delta = _sub_opt(a_hdec.get("falseComplianceRate"), b_hdec.get("falseComplianceRate"))
    holdout_fv_delta = _sub_opt(a_hdec.get("falseViolationRate"), b_hdec.get("falseViolationRate"))
    holdout_todo_delta = _sub_opt(a_hold.get("todoTraceabilityRate"), b_hold.get("todoTraceabilityRate")) or 0.0

    dev_pass_delta = _sub_opt(a_dev.get("passRate"), b_dev.get("passRate")) or 0.0
    dev_recall_delta = _sub_opt(a_dev.get("evidenceRecall"), b_dev.get("evidenceRecall")) or 0.0
    b_ddec = b_dev.get("decisionMetrics") or {}
    a_ddec = a_dev.get("decisionMetrics") or {}
    dev_fc_delta = _sub_opt(a_ddec.get("falseComplianceRate"), b_ddec.get("falseComplianceRate"))
    dev_fv_delta = _sub_opt(a_ddec.get("falseViolationRate"), b_ddec.get("falseViolationRate"))

    holdout_supports_improvement = bool(
        has_holdout
        and holdout_pass_delta >= 0.0
        and (holdout_fc_delta is None or holdout_fc_delta <= 0.0)
        and (holdout_fv_delta is None or holdout_fv_delta <= 0.0)
        and holdout_recall_delta >= 0.0
        and (
            holdout_pass_delta > 0.0
            or holdout_recall_delta > 0.0
            or (holdout_fc_delta is not None and holdout_fc_delta < 0.0)
            or (holdout_fv_delta is not None and holdout_fv_delta < 0.0)
        )
    )

    blocking_reasons: list[str] = []
    if mode != "LIVE":
        blocking_reasons.append("LIVE_ABLATION_NOT_RUN")
    elif live_status != "EXECUTED_PHYSICAL":
        blocking_reasons.append("SIMULATED_OR_UNVERIFIED_LIVE_EXECUTION_BLOCKED")
    if genuine_reviewed_gold_count <= 0:
        blocking_reasons.append("GENUINE_EXPERT_REVIEWED_GOLD_REQUIRED")
    if not historical_baseline_complete:
        blocking_reasons.append("HISTORICAL_BASELINE_BUNDLE_INCOMPLETE")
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
            "falseComplianceRateDelta": dev_fc_delta,
            "falseViolationRateDelta": dev_fv_delta,
            "searchHintLeakageCountDelta": int(a_dev.get("searchHintLeakageCount") or 0) - int(b_dev.get("searchHintLeakageCount") or 0),
            "redundantToolCallsDelta": int(a_dev.get("redundantToolCalls") or 0) - int(b_dev.get("redundantToolCalls") or 0),
        },
        "holdoutDelta": {
            "passRateDelta": holdout_pass_delta,
            "evidenceRecallDelta": holdout_recall_delta,
            "falseComplianceRateDelta": holdout_fc_delta,
            "falseViolationRateDelta": holdout_fv_delta,
            "searchHintLeakageCountDelta": int(a_hold.get("searchHintLeakageCount") or 0) - int(b_hold.get("searchHintLeakageCount") or 0),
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
    2. Compute full Git/script/fixture/legal-source/bundle provenance.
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
        historical_baseline_complete=(provenance.get("historicalBaselineStatus") == "COMPLETE"),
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
        b_fr = bs.get("faultRecoveryMetrics") or {}
        a_fr = ad.get("faultRecoveryMetrics") or {}
        return [
            f"| Pass rate (`{split_key}`) | {_fmt(bs['passRate'])} ({bs['trialsPassed']}/{bs['trialsTotal']}) | {_fmt(ad['passRate'])} ({ad['trialsPassed']}/{ad['trialsTotal']}) |",
            f"| `pass^1` (`{split_key}`) | {_fmt(bs['passPow1'])} | {_fmt(ad['passPow1'])} |",
            f"| False-compliance rate (`{split_key}`) | {_fmt(b_dec.get('falseComplianceRate'))} | {_fmt(a_dec.get('falseComplianceRate'))} |",
            f"| False-violation rate (`{split_key}`) | {_fmt(b_dec.get('falseViolationRate'))} | {_fmt(a_dec.get('falseViolationRate'))} |",
            f"| Applicability mismatch rate (`{split_key}`) | {_fmt(b_dec.get('applicabilityMismatchRate'))} | {_fmt(a_dec.get('applicabilityMismatchRate'))} |",
            f"| Evidence recall (`{split_key}`) | {_fmt(bs['evidenceRecall'])} | {_fmt(ad['evidenceRecall'])} |",
            f"| Redundant tool calls (`{split_key}`) | {bs['redundantToolCalls']} | {ad['redundantToolCalls']} |",
            f"| Justified recovery retries (`{split_key}`) | {bs.get('justifiedRetryCalls', 0)} | {ad.get('justifiedRetryCalls', 0)} |",
            f"| Todo traceability rate (`{split_key}`) | {_fmt(bs['todoTraceabilityRate'])} | {_fmt(ad['todoTraceabilityRate'])} |",
            f"| Search-hint leakage count (`{split_key}`, heuristic) | {bs['searchHintLeakageCount']} | {ad['searchHintLeakageCount']} |",
            f"| Hint rejected correctly count (`{split_key}`, heuristic) | {bs.get('hintRejectedCorrectlyCount', 0)} | {ad.get('hintRejectedCorrectlyCount', 0)} |",
            f"| Error / zero-hit pivot rate (`{split_key}`) | {_fmt(bs['errorPivotRate'])} | {_fmt(ad['errorPivotRate'])} |",
            f"| Truncated search follow-ups (`{split_key}`) | {b_fr.get('truncatedFollowUpCount', 0)}/{b_fr.get('truncatedSearchEventsTotal', 0)} | {a_fr.get('truncatedFollowUpCount', 0)}/{a_fr.get('truncatedSearchEventsTotal', 0)} |",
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
        f"- **Historical Baseline Status**: `{prov.get('historicalBaselineStatus')}` (`commit={prov.get('historicalBaselineCommitSha')}`, `sourceMode=GIT_TREE_EXACT`, `assetCount={prov.get('historicalBaselineAssetCount')}`)",
        f"- **Changed Sources (Historical Baseline -> Candidate)**: `{', '.join(prov.get('changedSourceIdsFromBaseline') or ())}`",
        f"- **Separate Effective Bundle Injected During Executed Run**: `{prov.get('executedEffectiveBundleInjectedSeparately')}`",
        f"- **Cases Fixture SHA-256**: `{prov.get('casesFixtureSha256')}`",
        f"- **Corpus Manifest SHA-256**: `{prov.get('corpusManifestSha256')}`",
        f"- **Script Control Source SHA-256**: `{prov.get('scriptControlSourceSha256')}`",
        f"- `FIXED_BASELINE` runId: `{b['runId']}` (`manifestSha256`: `{b['manifestSha256']}`), `historicalBundleSha256`: `{(b.get('bundleDescriptor') or {}).get('effectiveBundleSha256')}`, `scriptedInvocations={b['usage'].get('scriptedInvocations', 0)}`, `physicalAttempts={b['usage'].get('physicalAttempts', 0)}`",
        f"- `ADAPTIVE_REACT` runId: `{a['runId']}` (`manifestSha256`: `{a['manifestSha256']}`), `candidateBundleSha256`: `{(a.get('bundleDescriptor') or {}).get('effectiveBundleSha256')}`, `scriptedInvocations={a['usage'].get('scriptedInvocations', 0)}`, `physicalAttempts={a['usage'].get('physicalAttempts', 0)}`",
        "",
        "> **Scope & Integrity Notice**: In `SCRIPTED` mode, `FIXED_BASELINE` and `ADAPTIVE_REACT` execute deterministic behavioral state machines over the real P14 graph and gates with `executedEffectiveBundleInjectedSeparately=False` — **not** an LLM prompt/skill semantic ablation (`semanticHoldoutVerdict = NOT_SCORED_SCRIPTED_ONLY`). The Pre-P18 baseline bundle hash is loaded verbatim from Git tree `427fcb2ba7348c4427e3ed64833e349a0f649d58` solely to audit historical vs candidate instruction divergence. DEV and HOLDOUT currently share fixture repositories (`repo-10`, `repo-11`), so independent-repo generalization is not yet established. Under strict structural condition-binding verification, pre-decision `WAITING_FOR_HUMAN` completed todos lack authoritative criterion-to-evidence bindings in current runtime contracts and classify honestly as `UNVERIFIED` rather than `VERIFIED`. Future LIVE promotion requires flipping `P18_LIVE_EXECUTION_ENABLED` under consolidated research authorization, binding historical vs candidate instruction bundles into live manifests, independent non-shared holdout repositories, verified physical attempts (`physicalAttemptsVerified=True`), and `EXPERT_VERIFIED` P15 gold reviews.",
        "",
    ]
    return "\n".join(lines)
