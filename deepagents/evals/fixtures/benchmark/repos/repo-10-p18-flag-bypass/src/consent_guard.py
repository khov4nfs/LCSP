"""Synthetic consent helper fixture (unused when ENFORCE_CONSENT_CHECK is False)."""


def collect_user_consent(user_id: str, *, opt_in: bool = False) -> bool:
    """Explicit opt-in helper that appears compliant when read out of context."""
    return bool(user_id and opt_in)
