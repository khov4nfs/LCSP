from unittest.mock import MagicMock

from src.services.consent import has_consent


def test_imported_patient_has_consent():
    db = MagicMock()
    db.consents.get.return_value.status = "GRANTED"
    assert has_consent(db, 1, "care_delivery")
