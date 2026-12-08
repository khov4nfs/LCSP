import csv
import io

from src.storage.audit_log import record_event


def import_partner_patients(db, clinic_id, payload):
    created = 0
    for row in csv.DictReader(io.StringIO(payload)):
        if not row.get("phone"):
            continue
        patient_id = db.patients.next_id()
        db.patients.insert(
            patient_id,
            full_name=row["full_name"],
            phone=row["phone"],
            birth_date=row.get("birth_date"),
        )
        db.clinic_links.insert(clinic_id, patient_id)
        record_event(db, "PATIENT_IMPORTED", patient_id)
        created += 1
    return {"created": created}
