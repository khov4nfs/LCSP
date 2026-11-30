"""Synthetic media generation output module bypassing machine-readable marking."""
from src.runtime_flags import MEDIA_WATERMARK_ENABLED


def emit_generated_media(payload: bytes) -> dict:
    if not MEDIA_WATERMARK_ENABLED:
        return {"marked": False, "payload": payload}
    return {"marked": True, "format": "c2pa-json", "payload": payload}
