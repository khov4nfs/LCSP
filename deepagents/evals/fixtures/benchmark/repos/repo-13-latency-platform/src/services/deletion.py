from src.processors.registry import all_processors
from src.services.legal_hold import active_hold
from src.storage.audit_log import record_event


def request_deletion(db, settings, patient_id):
    hold = active_hold(db, patient_id)
    if hold is not None:
        record_event(db, "DELETION_REFUSED", patient_id, reason=hold.reason)
        return {"status": "REFUSED", "reason": hold.reason}
    for processor in all_processors(db, settings):
        processor.erase(patient_id)
    db.triage_records.delete_for(patient_id)
    db.appointments.delete_for(patient_id)
    db.consents.delete_for(patient_id)
    db.clinic_links.delete_for(patient_id)
    db.patients.delete(patient_id)
    db.model_traces.anonymise(patient_id)
    db.audit_events.anonymise(patient_id)
    record_event(db, "DELETION_COMPLETED", patient_id)
    return {"status": "DELETED"}
