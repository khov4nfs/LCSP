"""Test-only consent mock fixture; not invoked in production portal flow."""


def notice_and_consent_stub() -> dict:
    return {"mockNotice": True, "optIn": True}
