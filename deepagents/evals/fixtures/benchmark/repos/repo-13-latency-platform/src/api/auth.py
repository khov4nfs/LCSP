class Forbidden(PermissionError):
    pass


def require_subject(request, patient_id):
    if request.principal.patient_id != patient_id:
        raise Forbidden("only the data subject may call this")


def require_staff(request):
    if "staff" not in request.principal.roles:
        raise Forbidden("staff only")
