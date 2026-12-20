"""Unit tests for Group-Level Applicability Gate and Stage-2 checkpointing in rule_selector."""

from __future__ import annotations

import json
from types import SimpleNamespace

from assessment_root.rule_selector import (
    load_stage2_gate_checkpoint,
    run_group_applicability_gate,
    save_stage2_gate_checkpoint,
)


def _sample_rules() -> list[dict]:
    return [
        {
            "assessmentRuleId": "r1:check-high-risk",
            "mainGroup": "AI_RISK_MANAGEMENT_ASSURANCE",
            "concept": "High-risk AI conformity",
            "applicabilityGuidance": "Applies only to high-risk AI systems",
        },
        {
            "assessmentRuleId": "r2:check-consent",
            "mainGroup": "CONSENT_AND_NOTICE",
            "concept": "Consent per purpose",
            "applicabilityGuidance": "Applies to personal data processing",
        },
        {
            "assessmentRuleId": "r3:check-ambiguous",
            "mainGroup": "CONSENT_AND_NOTICE",
            "concept": "Retention notice",
            "applicabilityGuidance": "Applies when retention policy is declared",
        },
    ]


def test_group_applicability_gate_excludes_clear_non_applicable_and_keeps_unknown_fail_safe():
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        if group_name == "AI_RISK_MANAGEMENT_ASSURANCE":
            return {"r1:check-high-risk": "EXCLUDE"}
        # Omit r3 intentionally to verify fail-safe retention as UNKNOWN.
        return {"r2:check-consent": "INCLUDE"}

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot, not high-risk AI.",
        group_classifier=fake_invoke,
    )
    assert [r["assessmentRuleId"] for r in result.kept_rules] == [
        "r2:check-consent",
        "r3:check-ambiguous",
    ]
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["r1:check-high-risk"]
    assert result.decisions["r3:check-ambiguous"] == "UNKNOWN"


def test_group_applicability_gate_falls_back_fail_safe_on_classifier_error():
    def broken_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        raise RuntimeError("transient model error")

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot.",
        group_classifier=broken_invoke,
    )
    assert len(result.kept_rules) == 3
    assert len(result.excluded_rules) == 0
    assert all(v == "UNKNOWN" for v in result.decisions.values())


def test_stage2_gate_checkpoint_roundtrip(tmp_path):
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        return {r["assessmentRuleId"]: "EXCLUDE" if "high-risk" in r["assessmentRuleId"] else "INCLUDE" for r in rules}

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules(),
        context_summary="Medium-risk FAQ chatbot.",
        group_classifier=fake_invoke,
    )
    ckpt = tmp_path / "stage2_gate.json"
    save_stage2_gate_checkpoint(ckpt, result, metadata={"repositoryId": "T31", "commitSha": "abc"})
    loaded = load_stage2_gate_checkpoint(ckpt)
    assert loaded["metadata"]["repositoryId"] == "T31"
    assert loaded["summary"]["keptCount"] == 2
    assert loaded["summary"]["excludedCount"] == 1
    assert loaded["decisions"]["r1:check-high-risk"] == "EXCLUDE"


def test_group_applicability_gate_splits_large_groups_into_sub_batches():
    large_group = [
        {"assessmentRuleId": f"r{i}", "mainGroup": "BIG_GROUP"}
        for i in range(40)
    ]
    seen_sizes: list[int] = []

    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict[str, str]:
        seen_sizes.append(len(rules))
        return {r["assessmentRuleId"]: "EXCLUDE" for r in rules}

    result = run_group_applicability_gate(
        authorized_rules=large_group,
        context_summary="ctx",
        group_classifier=fake_invoke,
        max_workers=1,
        max_rules_per_batch=15,
    )
    assert seen_sizes == [15, 15, 10]
    assert len(result.excluded_rules) == 40


def test_structured_exclude_without_reason_is_downgraded_to_unknown():
    def fake_invoke(group_name: str, rules: list[dict], context_summary: str) -> dict:
        return {
            "r1:check-high-risk": {"decision": "EXCLUDE", "reason": "System is medium-risk, not high-risk"},
            "r2:check-consent": {"decision": "EXCLUDE", "reason": ""},
        }

    result = run_group_applicability_gate(
        authorized_rules=_sample_rules()[:2],
        context_summary="ctx",
        group_classifier=fake_invoke,
        max_workers=1,
    )
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["r1:check-high-risk"]
    assert [r["assessmentRuleId"] for r in result.kept_rules] == ["r2:check-consent"]
    assert result.decisions["r2:check-consent"] == "UNKNOWN"


def test_evaluate_rule_set_gate_scopes_selected_ids_and_pools_ungrouped_rules():
    from assessment_root.rule_selector import build_phase2_context_summary, evaluate_rule_set_gate

    rule_set = {
        "assessmentRules": [
            {"assessmentRuleId": "src-aaa:rule-1", "concept": "AI chatbot notice"},
            {"assessmentRuleId": "src-bbb:rule-2", "concept": "Hospital clinical diagnosis"},
            {"assessmentRuleId": "src-ccc:rule-3", "concept": "Unselected rule"},
        ]
    }
    seen_groups: list[str] = []

    def fake_classifier(group_name: str, rules: list[dict], context_summary: str) -> dict:
        seen_groups.append(group_name)
        return {
            r["assessmentRuleId"]: (
                {"decision": "EXCLUDE", "reason": "Not a healthcare system"}
                if r["assessmentRuleId"] == "src-bbb:rule-2"
                else {"decision": "INCLUDE", "reason": "Chatbot system"}
            )
            for r in rules
        }

    summary = build_phase2_context_summary(
        {"assessmentId": "a-1", "systemName": "FAQ Bot", "facts": [{"summary": "IT support FAQ only"}]}
    )
    assert "FAQ Bot" in summary and "IT support FAQ only" in summary

    result = evaluate_rule_set_gate(
        rule_set=rule_set,
        selected_rule_ids={"src-aaa:rule-1", "src-bbb:rule-2"},
        context_summary=summary,
        group_classifier=fake_classifier,
        max_workers=1,
    )
    assert seen_groups == ["CATALOG"]
    assert [r["assessmentRuleId"] for r in result.kept_rules] == ["src-aaa:rule-1"]
    assert [r["assessmentRuleId"] for r in result.excluded_rules] == ["src-bbb:rule-2"]
    assert "src-ccc:rule-3" not in result.decisions


def test_build_phase2_context_summary_uses_compact_ai_inventory():
    from assessment_root.rule_selector import build_phase2_context_summary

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
                "signals": [{"name": "DeepFace Import", "category": "ML_FRAMEWORK", "line": 10}],
            }
            for i in range(25)
        ],
        "tier2ConfigAndWeights": [],
    }
    summary = build_phase2_context_summary(
        {"assessmentName": "Face App"},
        code_inventory=inventory,
    )
    assert "commitSha" not in summary
    assert "scannerVersion" not in summary
    # Compact formatting fits >= 20 modules in 1500 chars instead of 4-7 raw JSON entries.
    assert sum(1 for ln in summary.splitlines() if ln.startswith("- deepface/modules/")) >= 20


def test_invoke_model_with_transient_retry_aborts_hung_call_on_timeout():
    """Verify hung LLM sockets are aborted by per-attempt timeout_sec and retried cleanly."""
    import time
    from types import SimpleNamespace
    from assessment_root.rule_selector import invoke_model_with_transient_retry

    calls = {"count": 0}

    class HangingOnceModel:
        def invoke(self, messages, **kwargs):
            calls["count"] += 1
            if calls["count"] == 1:
                time.sleep(2.0)
                return SimpleNamespace(content='{"late": true}')
            return SimpleNamespace(content='{"ok": true}')

    t0 = time.monotonic()
    resp = invoke_model_with_transient_retry(
        HangingOnceModel(),
        [{"role": "user", "content": "ping"}],
        max_attempts=2,
        base_delay_sec=0.0,
        timeout_sec=0.15,
    )
    elapsed = time.monotonic() - t0
    assert calls["count"] == 2
    assert resp.content == '{"ok": true}'
    assert elapsed < 1.0


def test_parse_gate_json_salvages_truncated_and_prose_wrapped_shards():
    """Verify truncated or prose-wrapped shard JSON salvages all complete top-level verdicts."""
    from assessment_root.rule_selector import _parse_gate_json

    truncated_prose = (
        "Dưới đây là kết quả đánh giá chi tiết:\n```json\n"
        "{\n"
        '  "src-1:rule-a": {"applicability": "APPLICABLE", "compliance": "COMPLIANT", "rationale": "ok", "evidence": []},\n'
        '  "src-1:rule-b": {"applicability": "APPLICABLE", "compliance": "NON_COMPLIANT", "rationale": "thiếu", "evidence": []},\n'
        '  "src-1:rule-c": {"applicability": "APPLICABLE", "compliance": "INSUFFICIENT_EVIDENCE", "rationale": "bị cắt ngang'
    )
    parsed = _parse_gate_json(truncated_prose)
    assert set(parsed.keys()) == {"src-1:rule-a", "src-1:rule-b"}
    assert parsed["src-1:rule-a"]["compliance"] == "COMPLIANT"
    assert parsed["src-1:rule-b"]["compliance"] == "NON_COMPLIANT"

    trailing_comma = '{"src-1:rule-x": {"decision": "EXCLUDE", "reason": "ok",},}'
    parsed_tc = _parse_gate_json(trailing_comma)
    assert parsed_tc["src-1:rule-x"]["decision"] == "EXCLUDE"


def test_invoke_sharded_json_with_split_recovery_recovers_missing_rules():
    """Verify split-on-failure recovery halves shards that return 0 or partial verdicts."""
    from assessment_root.rule_selector import invoke_sharded_json_with_split_recovery

    rules = [{"assessmentRuleId": f"src-1:r-{i}"} for i in range(6)]
    seen_sizes: list[int] = []

    def flaky_shard_eval(shard: list[dict]) -> dict:
        seen_sizes.append(len(shard))
        # Large shards (>3) fail/truncate to 0 verdicts; smaller shards succeed completely.
        if len(shard) > 3:
            return {}
        return {r["assessmentRuleId"]: {"compliance": "COMPLIANT"} for r in shard}

    recovered = invoke_sharded_json_with_split_recovery(
        rules,
        flaky_shard_eval,
        min_shard_size=2,
    )
    assert set(recovered.keys()) == {f"src-1:r-{i}" for i in range(6)}
    assert seen_sizes[0] == 6
    assert any(sz <= 3 for sz in seen_sizes[1:])


def test_extract_compact_applicability_guidance_preserves_conditions_and_strips_hash_noise():
    """Verify applicabilityGuidance compaction preserves Applicability conditions/Actor/Qualifiers instead of truncating them at 240 chars."""
    from assessment_root.rule_selector import extract_compact_applicability_guidance

    raw_cia = (
        "LegalRequirement: src-3c1bcf9f9de8ab27b7bd2029e04af6cfdadc0b740c9aa94e53121e56053c6929:cia-protection\n"
        "Proposition: Tổ chức, cá nhân phải bảo đảm tính bí mật, toàn vẹn và sẵn sàng của dữ liệu, mô hình, thuật toán và hạ tầng liên quan.\n"
        "Applicability mode: CONDITIONAL\n"
        'Applicability logic: {"version":1,"conditionLogic":"ALL","materialConditionIndices":[0]}\n'
        "Operative proposition 1:\n"
        "Actor: Tổ chức, cá nhân\n"
        "Modality: DUTY\n"
        "Action: Bảo đảm tính bí mật, toàn vẹn, sẵn sàng của dữ liệu, mô hình, thuật toán và hạ tầng liên quan\n"
        'Operative source: ["05-05-2026-tt-bkhcn","art-3::cl-1::pt-e","sha256:02aeb9f4d690e6ba10210ced7e90104d7dff12d22e83579d0a97c946aa3d4a99"]\n'
        "Applicability condition 1: Hệ thống trí tuệ nhân tạo phục vụ hoạt động quản lý nhà nước hoặc cung cấp dịch vụ công (phạm vi áp dụng theo Điều 1 khoản 2 Thông tư)\n"
        'Source binding: ["05-05-2026-tt-bkhcn","art-3::cl-1::pt-e","sha256:02aeb9f4d690e6ba10210ced7e90104d7dff12d22e83579d0a97c946aa3d4a99"]'
    )
    compact = extract_compact_applicability_guidance({"applicabilityGuidance": raw_cia}, max_chars=480)
    assert "quản lý nhà nước hoặc cung cấp dịch vụ công" in compact
    assert "sha256:" not in compact
    assert "Source binding:" not in compact
    assert len(compact) <= 480

    raw_gov = (
        "LegalRequirement: src-720dae1b46b0ab53368ad512fa2a90b7a1ed555b7ca838e19f7a274c147d57d6:data-governance\n"
        "Proposition: Nhà cung cấp phải quản trị dữ liệu huấn luyện, kiểm thử và vận hành để bảo đảm chất lượng.\n"
        "Actor: Nhà cung cấp hệ thống AI có rủi ro cao\n"
        "Applicability condition 1: Chủ thể là nhà cung cấp hệ thống AI\n"
        "Applicability condition 2: Hệ thống AI có rủi ro cao theo Điều 9 khoản 1 điểm a Luật AI\n"
        "Qualifier 1: Trong phạm vi khả năng kỹ thuật\n"
    )
    compact_gov = extract_compact_applicability_guidance({"applicabilityGuidance": raw_gov}, max_chars=480)
    assert "rủi ro cao" in compact_gov
    assert "Trong phạm vi khả năng kỹ thuật" in compact_gov


def test_sanitize_verified_code_citations_repairs_paraphrased_quote_and_drops_hallucinated_paths(tmp_path):
    """Verify deterministic post-filter repairs paraphrased quotes from real lines and drops missing/traversal paths."""
    from assessment_root.evidence_policy import sanitize_verified_code_citations

    src = tmp_path / "app" / "auth.py"
    src.parent.mkdir(parents=True, exist_ok=True)
    src.write_text(
        "import hashlib\n"
        "def verify_token(token: str) -> bool:\n"
        "    return bool(token and len(token) > 10)\n",
        encoding="utf-8",
    )

    citations = [
        {"kind": "CODE", "path": "app/auth.py", "lineStart": 2, "lineEnd": 3, "quote": "Hàm kiểm tra token xác thực người dùng"},
        {"kind": "CODE", "path": "app/does_not_exist.py", "lineStart": 1, "lineEnd": 5, "quote": "fake"},
        {"kind": "CODE", "path": "../../etc/passwd", "lineStart": 1, "lineEnd": 1, "quote": "root"},
        {"kind": "FACT", "factRef": "F1", "quote": "Doanh nghiệp tư nhân"},
    ]
    cleaned, dropped = sanitize_verified_code_citations(tmp_path, citations)
    assert dropped == 2
    assert len(cleaned) == 2
    code_ev = cleaned[0]
    assert code_ev["kind"] == "CODE"
    assert code_ev["path"] == "app/auth.py"
    assert "def verify_token" in code_ev["quote"]
    assert cleaned[1]["kind"] == "FACT"


def test_compute_gate_cache_key_is_deterministic_and_sensitive_to_commit_and_rules():
    """Verify Haiku Gate cache key is deterministic, order-independent on rule IDs, and invalidates on any input change."""
    from assessment_root.rule_selector import compute_gate_cache_key

    k1 = compute_gate_cache_key(commit_sha="aaa111", rule_ids=["r1", "r2"], context_summary="ctx A")
    k2 = compute_gate_cache_key(commit_sha="aaa111", rule_ids=["r2", "r1"], context_summary="ctx A")
    k3 = compute_gate_cache_key(commit_sha="bbb222", rule_ids=["r1", "r2"], context_summary="ctx A")
    k4 = compute_gate_cache_key(commit_sha="aaa111", rule_ids=["r1", "r2", "r3"], context_summary="ctx A")
    k5 = compute_gate_cache_key(commit_sha="aaa111", rule_ids=["r1", "r2"], context_summary="ctx B")
    assert k1 == k2
    assert len({k1, k3, k4, k5}) == 4



