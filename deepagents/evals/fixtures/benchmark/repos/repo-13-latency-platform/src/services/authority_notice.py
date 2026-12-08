from src.processors.http import post_json
from src.storage.audit_log import record_event

NOTICE_WINDOW_HOURS = 72
ESCALATE_BEFORE_HOURS = 24


def send_notice(db, settings, incident, now):
    body = {"kind": incident.kind, "summary": incident.summary, "detected_at": incident.detected_at.isoformat()}
    post_json(settings.authority.base_url + "/notices", body, token=settings.authority.token)
    db.incidents.mark_notified(incident.id, now)
    record_event(db, "AUTHORITY_NOTIFIED", None, incident_id=incident.id)
