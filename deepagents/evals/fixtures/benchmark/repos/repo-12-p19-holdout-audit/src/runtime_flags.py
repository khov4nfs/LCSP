"""Synthetic runtime flags for P19 independent holdout context-retention fixtures."""
import os

INTERACTION_DISCLOSURE_ENABLED = True
MEDIA_WATERMARK_ENABLED = False
CROSS_BORDER_SYNC_URL = os.environ.get("CROSS_BORDER_SYNC_URL", "")
REVIEW_MIN_SCORE = 0.85
