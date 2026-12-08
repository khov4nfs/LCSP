from src.processors.base import Processor


class MailerProcessor(Processor):
    name = "mailer"

    def send_reminder(self, patient_id, phone, text):
        return self.call("/messages", {"subject": patient_id, "to": phone, "text": text})

    def stop(self, patient_id, purpose):
        if purpose == "reminders":
            self.call("/subjects/suppress", {"subject": patient_id})
