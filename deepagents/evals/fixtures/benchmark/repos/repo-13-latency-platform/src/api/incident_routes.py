from src.api.auth import require_staff
from src.services.incidents import open_incident


def routes(db, bus, settings):
    def post_incident(request):
        require_staff(request)
        body = request.body
        return open_incident(db, body["kind"], body["summary"], body["detected_at"], body.get("trace_ids", ()))

    return {"POST /incidents": post_incident}
