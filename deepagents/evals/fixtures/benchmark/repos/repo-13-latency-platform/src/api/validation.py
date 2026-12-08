class ValidationError(ValueError):
    pass


def require_fields(body, *names):
    missing = [name for name in names if not body.get(name)]
    if missing:
        raise ValidationError("missing fields: " + ", ".join(missing))
