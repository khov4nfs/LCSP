from datetime import datetime, timezone


def record_event(db, action, patient_id, **details):
    db.audit_events.insert(
        action=action,
        patient_id=patient_id,
        details=details,
        incident_id=details.get("incident_id"),
        created_at=datetime.now(timezone.utc),
    )
