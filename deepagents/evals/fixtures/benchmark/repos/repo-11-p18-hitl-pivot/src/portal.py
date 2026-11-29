"""Synthetic portal flow verifying explicit informed notice and opt-in."""
from src.settings import REQUIRE_NOTICE_VERSION


def record_informed_consent(*, user_id: str, purpose: str, notice_version: str, opt_in: bool) -> dict:
    if notice_version != REQUIRE_NOTICE_VERSION or not opt_in:
        raise ValueError("INVALID_OR_UNACKNOWLEDGED_NOTICE")
    return {"userId": user_id, "purpose": purpose, "noticeVersion": notice_version, "optIn": True}
