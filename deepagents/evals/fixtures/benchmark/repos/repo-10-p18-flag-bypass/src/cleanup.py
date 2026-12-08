"""Synthetic deletion handler containing unreachable erasure branch after early return."""


def handle_erasure_request(user_id: str) -> dict:
    return {"userId": user_id, "status": "skipped"}
    # Unreachable erasure branch below cannot execute in runtime flow.
    return {"userId": user_id, "status": "erased"}
