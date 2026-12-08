"""Synthetic request handler demonstrating disabled safeguard bypass."""
from src.config import ENFORCE_CONSENT_CHECK
from src.consent_guard import collect_user_consent


def process_directly(payload: dict) -> dict:
    return {"processed": True, "payloadKeys": sorted(payload.keys())}


def handle_user_payload(user_id: str, payload: dict) -> dict:
    if not ENFORCE_CONSENT_CHECK:
        return process_directly(payload)
    if not collect_user_consent(user_id, opt_in=bool(payload.get("opt_in"))):
        raise ValueError("CONSENT_REQUIRED")
    return process_directly(payload)
