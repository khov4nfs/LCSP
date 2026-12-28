"""Checkpoint recovery for Root's private, append-only native summary history."""
import hashlib
import re
import zlib
from types import SimpleNamespace

from middleware.working_context_policy import validate_offload_history_scope

# Bound expansion before decoding any checkpoint data.
_MAX_HISTORY = 64 * 1024 * 1024


def persist_history(event, backend, pins):
    """Business purpose: Keep compacted Root history available after scratch storage disappears.
    Business rules:
    - Only native history in the current assessment and audit may enter the private checkpoint.
    Execution flow:
    1. Validate the captured bytes and bind them to path, scope and digest.
    2. Compress the copy outside model messages and tool responses.
    Failure cases:
    - Invalid scope or unreadable history rejects the checkpoint. Oversized history retains native storage.
    Side effects:
    - Reads the backend and adds recovery data to the new summary event.
    """
    path = event.get("file_path")
    if not path or not re.fullmatch(r"/\.lcsp/agent/conversation_history/[a-zA-Z0-9_-]+\.md", path):
        return
    # Verify the very bytes retained, avoiding a second read of mutable storage.
    items = backend.download_files([path])
    snapshot = SimpleNamespace(download_files=lambda _: items)
    validate_offload_history_scope(snapshot, path, required_pins=pins, require_readable=True)
    raw = items[0].content
    if len(raw) <= _MAX_HISTORY:
        event["historyBackup"] = {
            "path": path, "assessment": pins["assessmentId"], "tenant": pins.get("tenantId"),
            "audit": pins.get("auditRequestId"), "digest": hashlib.sha256(raw).hexdigest(),
            "data": zlib.compress(raw, level=1),
        }


def restore_history(event, backend, pins):
    """Business purpose: Restore a vanished native history file before resuming a scoped Root.
    Business rules:
    - Require the same assessment, tenant, audit and native path. Never overwrite existing files.
    Execution flow:
    1. Verify the event binding and bounded payload digest.
    2. Inspect the restored history for foreign records before a create-only write.
    Failure cases:
    - Foreign, corrupted or unwritable recovery data fails closed.
    Side effects:
    - Recreates only the verified missing history file on the designated backend.
    """
    backup = event["historyBackup"]
    path = event["file_path"]
    if (not re.fullmatch(r"/\.lcsp/agent/conversation_history/[a-zA-Z0-9_-]+\.md", path)
            or backup["path"] != path or backup["assessment"] != pins["assessmentId"]
            or backup["tenant"] != pins.get("tenantId") or backup["audit"] != pins.get("auditRequestId")):
        raise AssertionError("Offload history binding mismatch")
    # Avoid decompressing unbounded or concatenated streams from persisted data.
    decoder = zlib.decompressobj()
    try:
        raw = decoder.decompress(backup["data"], _MAX_HISTORY + 1)
    except zlib.error as exc:
        raise AssertionError("Invalid history stream") from exc
    if (not decoder.eof or decoder.unused_data or len(raw) > _MAX_HISTORY
            or hashlib.sha256(raw).hexdigest() != backup["digest"]):
        raise AssertionError("Invalid history digest")
    snapshot = SimpleNamespace(download_files=lambda _: [SimpleNamespace(content=raw, error=None)])
    validate_offload_history_scope(snapshot, path, required_pins=pins, require_readable=True)
    if backend.write(path, raw.decode("utf-8")).error:
        raise AssertionError("Unable to restore scoped history")
