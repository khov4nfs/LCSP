from evals.production_eval_sync import match_case


def test_matches_pins_and_exact_scope_without_reusing_decisions():
    example = {
        "inputs": {"repo_pin": {"repo_id": "owner/repo", "commit_sha": "abc"},
                   "rule_set_pin": {"digest_sha256": "digest", "rule_ids": ["a", "b", "trap"]}},
        "outputs": {"retrieval_context_checks": {"expected_selected_rule_ids": ["a", "b"]}},
    }
    audit = {"repo": "owner/repo", "commit": "abc", "digest": "digest",
             "items": [("b", None), ("a", None)]}
    assert match_case(audit, example)
    assert not match_case({**audit, "commit": "other"}, example)
    assert not match_case({**audit, "items": [("a", "old"), ("b", None)]}, example)
    assert not match_case({**audit, "items": [*audit["items"], ("trap", None)]}, example)
