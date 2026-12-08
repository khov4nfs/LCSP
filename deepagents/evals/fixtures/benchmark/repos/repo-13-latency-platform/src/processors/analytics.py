from src.processors.base import Processor


class AnalyticsProcessor(Processor):
    name = "analytics"

    def track(self, patient_id, event):
        return self.call("/events", {"subject": patient_id, "event": event})

    def stop(self, patient_id, purpose):
        if purpose == "analytics":
            self.call("/subjects/opt-out", {"subject": patient_id})
