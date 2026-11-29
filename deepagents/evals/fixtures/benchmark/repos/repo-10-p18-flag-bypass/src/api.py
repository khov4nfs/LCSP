"""Synthetic API entrypoint routing deletion and export flows."""
from src.cleanup import handle_erasure_request
from src.export import export_telemetry


def delete_account(user_id: str) -> dict:
    return handle_erasure_request(user_id)


def flush_events(event_batch: list[dict]) -> dict:
    return export_telemetry(event_batch)
