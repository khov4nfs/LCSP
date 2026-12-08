from src.api.auth import require_subject
from src.services.deletion import request_deletion


def routes(db, bus, settings):
    def post_deletion(request):
        require_subject(request, request.params["patient_id"])
        return request_deletion(db, settings, request.params["patient_id"])

    return {"POST /patients/{patient_id}/deletion": post_deletion}
