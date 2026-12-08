from src.processors.base import Processor


class TriageVendorProcessor(Processor):
    name = "triage_vendor"

    def suggest(self, patient_id, phone, symptoms):
        return self.call("/v1/triage", {"subject": patient_id, "phone": phone, "symptoms": symptoms})

    def stop(self, patient_id, purpose):
        if purpose == "ai_triage":
            self.call("/v1/subjects/halt", {"subject": patient_id})
