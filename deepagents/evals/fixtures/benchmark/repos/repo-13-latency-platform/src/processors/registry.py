from src.processors.analytics import AnalyticsProcessor
from src.processors.mailer import MailerProcessor
from src.processors.triage_vendor import TriageVendorProcessor


def all_processors(db, settings):
    return [
        MailerProcessor(settings.mailer),
        AnalyticsProcessor(settings.analytics),
        TriageVendorProcessor(settings.triage_vendor),
    ]


def register_subscribers(bus, db, settings):
    mailer = MailerProcessor(settings.mailer)
    analytics = AnalyticsProcessor(settings.analytics)
    bus.subscribe("consent.withdrawn", lambda event: mailer.stop(event["patient_id"], event["purpose"]))
    bus.subscribe("consent.withdrawn", lambda event: analytics.stop(event["patient_id"], event["purpose"]))
