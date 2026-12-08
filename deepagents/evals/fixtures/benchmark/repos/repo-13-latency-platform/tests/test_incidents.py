from unittest.mock import MagicMock

from src.services.incidents import open_incident


def test_breach_gets_a_deadline():
    db = MagicMock()
    open_incident(db, "PERSONAL_DATA_BREACH", "leak", "2026-06-01T00:00:00+00:00")
    assert db.incidents.insert.call_args.kwargs["notify_by"] is not None
