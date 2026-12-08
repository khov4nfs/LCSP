"""Test-only stub matching deletion keywords; non-production fixture."""


def erase_personal_data_stub(user_id: str) -> dict:
    return {"userId": user_id, "deleted": True}
