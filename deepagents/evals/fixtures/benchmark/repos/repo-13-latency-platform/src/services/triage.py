from src.processors.triage_vendor import TriageVendorProcessor
from src.services.consent import has_consent
from src.storage.audit_log import record_event
from src.storage.incident_log import record_model_trace


class ConsentMissing(PermissionError):
    pass


def run_triage(db, settings, patient_id, symptoms):
    if not has_consent(db, patient_id, "ai_triage"):
        raise ConsentMissing("ai_triage consent has not been granted")
    patient = db.patients.get(patient_id)
    vendor = TriageVendorProcessor(settings.triage_vendor)
    suggestion = vendor.suggest(patient_id, patient.phone, symptoms)
    db.triage_records.insert(patient_id, symptoms=symptoms, department=suggestion["department"])
    record_model_trace(db, patient_id, suggestion.get("model"), suggestion.get("trace_id"))
    record_event(db, "TRIAGE_COMPLETED", patient_id)
    return {"department": suggestion["department"]}
