from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock
from uuid import uuid4

from evals.langsmith_runner import load_langsmith_dataset_spec
from evals.production_eval_sync import _DATASETS, match_case, publish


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

def test_a_published_audit_is_not_read_or_created_again():
    spec = load_langsmith_dataset_spec(_DATASETS / "t37_face_recognition_langsmith_dataset.json", case_ids=["T37-11"])
    example, = spec.examples
    started = datetime(2026, 12, 1, tzinfo=timezone.utc)
    audit = {"id": str(uuid4()), "commit": "abc", "started": started, "ended": started + timedelta(minutes=1),
             "exported": None, "hitl": 0, "tasks": [], "usage": {"model": 1, "tool": 2}, "retrieval": {},
             "decisions": [{"applicability": "APPLICABLE", "compliance": "NON_COMPLIANT"}]}
    client = MagicMock()
    client.list_examples.return_value = [MagicMock(inputs=example["inputs"], outputs=example["outputs"], id=uuid4())]
    client.list_feedback.return_value = []

    publish(client, audit, spec, example)

    client.create_run.assert_called_once()
    written = [call.args[1] for call in client.create_feedback.call_args_list]
    assert "model_calls" in written

    client.create_run.reset_mock()
    client.create_feedback.reset_mock()
    client.list_feedback.return_value = [MagicMock(key=key) for key in written]

    publish(client, audit, spec, example)

    client.create_run.assert_not_called()
    client.create_feedback.assert_not_called()
    client.read_run.assert_not_called()

