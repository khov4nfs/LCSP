from datetime import datetime, timedelta

from src.services.authority_notice import NOTICE_WINDOW_HOURS
from src.storage.audit_log import record_event
from src.storage.incident_log import attach_to_incident

NOTIFIABLE_KINDS = ("PERSONAL_DATA_BREACH", "AI_SERIOUS_INCIDENT")


def open_incident(db, kind, summary, detected_at, trace_ids=()):
    detected = datetime.fromisoformat(detected_at)
    incident_id = db.incidents.insert(
        kind=kind,
        summary=summary,
        detected_at=detected,
        notify_by=detected + timedelta(hours=NOTICE_WINDOW_HOURS) if kind in NOTIFIABLE_KINDS else None,
        notified_at=None,
    )
    attach_to_incident(db, incident_id, trace_ids)
    record_event(db, "INCIDENT_OPENED", None, incident_id=incident_id)
    return {"incident_id": incident_id}
