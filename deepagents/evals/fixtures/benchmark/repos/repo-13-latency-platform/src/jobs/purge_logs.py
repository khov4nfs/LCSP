from datetime import timedelta

from src.storage.retention import retention_days


def run(db, settings, now):
    for table in (db.audit_events, db.model_traces):
        cutoff = now - timedelta(days=retention_days(settings, table.name))
        for row in table.older_than(cutoff):
            if row.incident_id is not None:
                continue
            table.delete(row.id)
