from src.services.consent import grant_consent
from src.storage.audit_log import record_event


class ConsentRequired(ValueError):
    pass


def register_patient(db, body, *, source):
    purposes = body.get("purposes") or []
    if "care_delivery" not in purposes:
        raise ConsentRequired("care_delivery consent is required before registration")
    patient_id = db.patients.next_id()
    for purpose in purposes:
        grant_consent(db, patient_id, purpose, channel=source)
    db.patients.insert(
        patient_id,
        full_name=body["full_name"],
        phone=body["phone"],
        birth_date=body.get("birth_date"),
    )
    record_event(db, "PATIENT_REGISTERED", patient_id)
    return {"patient_id": patient_id}
