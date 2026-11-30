"""Synthetic telemetry export module parameterized by runtime environment."""
from src.config import EXPORT_REGION_ENDPOINT


def export_telemetry(event_batch: list[dict]) -> dict:
    endpoint = EXPORT_REGION_ENDPOINT or "UNCONFIGURED"
    return {"endpoint": endpoint, "count": len(event_batch)}
