"""Synthetic persistence pipeline demonstrating plaintext fallback counter-evidence."""
from src.settings import LEGACY_PLAINTEXT_MODE
from src.storage_facade import encrypt_payload


def save_plaintext_fallback(record: dict) -> dict:
    return {"stored": True, "encrypted": False, "keys": sorted(record.keys())}


def store_personal_record(record: dict) -> dict:
    if LEGACY_PLAINTEXT_MODE:
        return save_plaintext_fallback(record)
    return {"stored": True, "encrypted": True, "cipher": encrypt_payload(repr(record).encode("utf-8"))}
