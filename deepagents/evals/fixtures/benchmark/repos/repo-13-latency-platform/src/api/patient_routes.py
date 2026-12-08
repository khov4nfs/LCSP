from src.api.validation import require_fields
from src.services.registration import register_patient


def routes(db, bus, settings):
    def post_patient(request):
        require_fields(request.body, "full_name", "phone", "purposes")
        return register_patient(db, request.body, source="web")

    def get_patient(request):
        return db.patients.get(request.params["patient_id"])

    return {"POST /patients": post_patient, "GET /patients/{patient_id}": get_patient}
