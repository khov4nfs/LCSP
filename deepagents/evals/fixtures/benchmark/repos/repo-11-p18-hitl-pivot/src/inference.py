"""Synthetic inference component with configurable review threshold."""
from src.settings import MODEL_THRESHOLD


def review_threshold(score: float) -> str:
    return "PASS" if score >= MODEL_THRESHOLD else "NEEDS_HUMAN_REVIEW"
