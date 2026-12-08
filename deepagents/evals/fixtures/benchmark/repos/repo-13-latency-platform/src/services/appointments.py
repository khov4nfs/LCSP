from src.services.consent import has_consent
from src.storage.audit_log import record_event


def book(db, patient_id, department, starts_at):
    appointment_id = db.appointments.insert(patient_id, department=department, starts_at=starts_at)
    record_event(db, "APPOINTMENT_BOOKED", patient_id)
    return appointment_id


def due_reminders(db, now, window):
    for appointment in db.appointments.between(now, now + window):
        if has_consent(db, appointment.patient_id, "reminders"):
            yield appointment
