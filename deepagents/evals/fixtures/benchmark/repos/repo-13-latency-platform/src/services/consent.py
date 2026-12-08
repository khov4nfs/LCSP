from src.storage.audit_log import record_event

PURPOSES = ("care_delivery", "reminders", "analytics", "ai_triage")


def grant_consent(db, patient_id, purpose, channel):
    if purpose not in PURPOSES:
        raise ValueError("unknown purpose")
    db.consents.upsert(patient_id, purpose, status="GRANTED", channel=channel)
    record_event(db, "CONSENT_GRANTED", patient_id, purpose=purpose)


def has_consent(db, patient_id, purpose):
    row = db.consents.get(patient_id, purpose)
    return row is not None and row.status == "GRANTED"


def withdraw_consent(db, bus, patient_id, purpose):
    db.consents.upsert(patient_id, purpose, status="WITHDRAWN", channel="subject_request")
    record_event(db, "CONSENT_WITHDRAWN", patient_id, purpose=purpose)
    bus.publish("consent.withdrawn", {"patient_id": patient_id, "purpose": purpose})
    return {"status": "WITHDRAWN"}
