from src.api.validation import require_fields
from src.services.triage import run_triage


def routes(db, bus, settings):
    def post_triage(request):
        require_fields(request.body, "patient_id", "symptoms")
        return run_triage(db, settings, request.body["patient_id"], request.body["symptoms"])

    return {"POST /triage": post_triage}
