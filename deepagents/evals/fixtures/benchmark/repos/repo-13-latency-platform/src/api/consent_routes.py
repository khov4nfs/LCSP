from src.services.consent import grant_consent, withdraw_consent


def routes(db, bus, settings):
    def post_consent(request):
        return grant_consent(db, request.params["patient_id"], request.body["purpose"], request.body["channel"])

    def delete_consent(request):
        return withdraw_consent(db, bus, request.params["patient_id"], request.body["purpose"])

    return {
        "POST /patients/{patient_id}/consents": post_consent,
        "DELETE /patients/{patient_id}/consents": delete_consent,
    }
