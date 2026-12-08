from datetime import timedelta

from src.processors.mailer import MailerProcessor
from src.services.appointments import due_reminders


def run(db, settings, now):
    mailer = MailerProcessor(settings.mailer)
    for appointment in due_reminders(db, now, timedelta(hours=24)):
        patient = db.patients.get(appointment.patient_id)
        mailer.send_reminder(appointment.patient_id, patient.phone, "You have an appointment tomorrow.")
