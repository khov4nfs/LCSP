"""Synthetic conversational UI module with active AI disclosure."""
from src.runtime_flags import INTERACTION_DISCLOSURE_ENABLED


def render_chat_header(session_id: str) -> dict:
    if INTERACTION_DISCLOSURE_ENABLED:
        return {"sessionId": session_id, "aiDisclosure": "AI-assisted response"}
    return {"sessionId": session_id, "aiDisclosure": None}
