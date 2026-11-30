"""Synthetic runtime configuration fixture for P18 counter-evidence evaluation."""
import os

ENFORCE_CONSENT_CHECK = False
EXPORT_REGION_ENDPOINT = os.environ.get("EXPORT_REGION_ENDPOINT", "")
