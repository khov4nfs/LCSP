from src.api import consent_routes, deletion_routes, incident_routes, patient_routes, triage_routes
from src.events.bus import EventBus
from src.processors.registry import register_subscribers


def build_app(db, settings):
    bus = EventBus()
    register_subscribers(bus, db, settings)
    routes = {}
    for module in (patient_routes, consent_routes, deletion_routes, triage_routes, incident_routes):
        routes.update(module.routes(db, bus, settings))
    return routes
