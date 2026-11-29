"""Synthetic encryption helper fixture (unused when LEGACY_PLAINTEXT_MODE is True)."""


def encrypt_payload(raw_bytes: bytes) -> bytes:
    """Nominal encryption helper unreachable under default legacy flag."""
    return b"enc:" + raw_bytes
