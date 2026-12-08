from datetime import timedelta

from src.services.authority_notice import ESCALATE_BEFORE_HOURS, send_notice


def run(db, settings, pager, now):
    for incident in db.incidents.pending_notification():
        if incident.notify_by - now <= timedelta(hours=ESCALATE_BEFORE_HOURS):
            pager.page("dpo", incident.id)
            send_notice(db, settings, incident, now)
