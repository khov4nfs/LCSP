"""Explicitly injected SQLite recovery adapter for legacy tests and forensic reads.

This module is outside the worker runtime import graph. New worker recovery uses the
NestJS API adapter and cannot select this database through environment settings.
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from middleware.envelope_encryption import WorkerEnvelopeKeyring, compute_recovery_aad, CorruptedEnvelopeError


def dev_resample_replaces_recovery_row() -> bool:
    """Business purpose: Allow a local development rerun to replace an abandoned paid-answer fixture.

    Business rules:
    - Only the explicit development flag enables replacement; production keeps one answer per graph step.
    Execution flow:
    1. Check the flag and deployment environment before legacy SQLite insertion.
    Failure cases:
    - Missing flag or production environment retains the uniqueness failure.
    Side effects:
    - Pure environment read; no persistence.
    """
    # Why: Preserve the existing development-only resampling behavior while isolating SQLite from production imports.
    # How: Require an explicit flag and reject it whenever the runtime identifies as production.
    # Invariant: The server-backed production recovery adapter never selects this legacy policy.
    return (
        os.environ.get("LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE", "").strip() == "1"
        and os.environ.get("NODE_ENV", "").strip().lower() != "production"
    )


class CapabilityRecoveryStore:
    """Encrypted SQLite persistence store for in-flight capability recovery."""

    def __init__(self, db_path: str | Path, keyring: WorkerEnvelopeKeyring) -> None:
        self.db_path = Path(db_path)
        self.keyring = keyring
        self._init_db()

    def record_physical_tool_call_causation(self, run_id: str, invocation_id: str, response: Any) -> int:
        """Business purpose: Preserve physical tool-call attribution in an explicitly injected legacy store.

        Business rules:
        - This SQLite adapter is used only when a caller deliberately supplies the legacy store.
        - Repeated provider tool IDs retain ambiguous origin rather than inventing a verdict.
        Execution flow:
        1. Forward the server-issued invocation and model response to the isolated causation index.
        Failure cases:
        - Missing or conflicting identifiers propagate and stop response handoff.
        Side effects:
        - Writes identifiers to the injected legacy SQLite database only.
        """
        # Why: The middleware must use one explicit store protocol and never choose SQLite by fallback.
        # How: Keep legacy causation behind this adapter method for isolated tests and forensic replay.
        # Invariant: Production creates ApiCapabilityRecoveryStore and cannot select this class implicitly.
        from legacy_sqlite.model_output_causation import record_physical_tool_call_causation

        return record_physical_tool_call_causation(self.db_path, run_id, invocation_id, response)

    def _init_db(self) -> None:
        """Business purpose: Initialize SQLite database schema and durability PRAGMAs.

        Business rules:
        - WAL mode enabled for concurrent reader/writer isolation.
        - Synchronous mode FULL enabled to guarantee durability before process return.
        - Idempotent schema initialization; creates capability_recovery and invocation_usage_evidence tables if not exists.

        Execution flow:
        1. Ensure parent directory exists.
        2. Open SQLite connection with 10s timeout.
        3. Execute PRAGMAs and CREATE TABLE statements.
        4. Commit transaction and close connection.

        Failure cases:
        - SQLite file lock or permission errors propagate to caller.

        Side effects:
        - Creates local database file and tables on worker disk.
        """
        # Why: Ensure worker-local durable persistence tables exist with crash-safe WAL journaling.
        # How: Execute PRAGMA journal_mode=WAL, PRAGMA synchronous=FULL, and CREATE TABLE DDLs.
        # Invariants: Recovery tables must be durable before capability consume or provider call.
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=FULL")
            conn.execute("""
                CREATE TABLE IF NOT EXISTS capability_recovery (
                    admission_id TEXT PRIMARY KEY,
                    invocation_id TEXT NOT NULL,
                    run_id TEXT NOT NULL,
                    encrypted_envelope TEXT NOT NULL,
                    created_at TEXT NOT NULL DEFAULT (datetime('now', 'utc'))
                )
            """)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS invocation_usage_evidence (
                    invocation_id TEXT PRIMARY KEY,
                    evidence_payload TEXT NOT NULL,
                    committed_at TEXT NOT NULL DEFAULT (datetime('now', 'utc'))
                )
            """)
            # Why: LangGraph may crash after a paid response but before its model-node checkpoint.
            # How: Keep only authenticated ciphertext and an explicit expiry for a bounded replay window.
            # Invariant: Response plaintext and prompts never enter the usage evidence table.
            conn.execute("""
                CREATE TABLE IF NOT EXISTS model_response_recovery (
                    admission_id TEXT PRIMARY KEY,
                    invocation_id TEXT NOT NULL,
                    run_id TEXT NOT NULL,
                    step_id TEXT NOT NULL,
                    encrypted_response TEXT NOT NULL,
                    expires_at TEXT NOT NULL,
                    terminal_ack INTEGER NOT NULL DEFAULT 0 CHECK (terminal_ack IN (0, 1)),
                    UNIQUE (run_id, step_id)
                )
            """)
            # Why: Workers may already have the first version of this local table on disk.
            # How: Add the terminal marker without dropping encrypted responses during startup.
            # Invariant: Existing rows remain non-replayable until the server confirms settlement.
            columns = {row[1] for row in conn.execute("PRAGMA table_info(model_response_recovery)")}
            if "terminal_ack" not in columns:
                conn.execute("ALTER TABLE model_response_recovery ADD COLUMN terminal_ack INTEGER NOT NULL DEFAULT 0")
            # Why: Older local stores may predate the graph-step uniqueness constraint.
            # How: Build an explicit unique index; duplicate historical rows make startup fail closed.
            # Invariant: A replay lookup must never choose one of multiple paid answers nondeterministically.
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS model_response_recovery_run_step_unique "
                "ON model_response_recovery(run_id, step_id)"
            )
            # Why: Expiry that only blocks reads still retains customer output ciphertext indefinitely.
            # How: Purge rows at startup before admitting any more physical calls.
            # Invariant: Response retention cleanup never deletes usage or capability evidence.
            conn.execute(
                "DELETE FROM model_response_recovery WHERE expires_at <= ?",
                (datetime.now(timezone.utc).isoformat(),),
            )
            conn.commit()

    def record_model_response(
        self, admission_id: str, invocation_id: str, run_id: str, step_id: str,
        response: dict[str, Any], expires_at: datetime,
    ) -> None:
        """Business purpose: Preserve a paid model response until its graph checkpoint can commit.

        Business rules:
        - Bind response ciphertext to admission, physical invocation, run, and logical step.
        - Store only encrypted response bytes; the caller owns payload minimization and retention choice.
        Execution flow:
        1. Authenticate the expiry and response shape.
        2. Encrypt JSON with a response-specific AAD.
        3. Commit the ciphertext with SQLite FULL durability.
        Failure cases:
        - Invalid expiry, encryption failure, or disk failure aborts before replay is allowed.
        Side effects:
        - Writes one worker-local encrypted response row.
        """
        # Why: A token receipt alone cannot reconstruct an answer lost before checkpointing.
        # How: Encrypt under AAD that also contains the stable graph step ID.
        # Invariant: A different step or run can never consume this paid response.
        if expires_at.tzinfo is None or not isinstance(response, dict):
            raise ValueError("Response expiry must be timezone-aware and response must be an object")
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        encrypted = self.keyring.encrypt_payload(json.dumps(response, sort_keys=True).encode("utf-8"), aad)
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA synchronous=FULL")
            # Why: Existing local development runs can deliberately re-sample a discarded graph step.
            # How: Replace the prior ciphertext only under the explicit non-production flag.
            # Invariant: Production and ordinary tests retain one paid answer per run and step.
            if dev_resample_replaces_recovery_row():
                conn.execute("DELETE FROM model_response_recovery WHERE run_id = ? AND step_id = ?", (run_id, step_id))
            conn.execute(
                """INSERT INTO model_response_recovery
                (admission_id, invocation_id, run_id, step_id, encrypted_response, expires_at)
                VALUES (?, ?, ?, ?, ?, ?)""",
                (admission_id, invocation_id, run_id, step_id, encrypted, expires_at.astimezone(timezone.utc).isoformat()),
            )
            conn.commit()

    def get_model_response(
        self, admission_id: str, invocation_id: str, run_id: str, step_id: str,
    ) -> dict[str, Any] | None:
        """Business purpose: Recover a paid answer for the exact graph step after a crash.

        Business rules:
        - Require exact admission, physical invocation, run, and step match and a live TTL.
        - Corrupted ciphertext fails closed without returning content.
        Execution flow:
        1. Read the matching row and check expiry.
        2. Authenticate the ciphertext against its row identities.
        3. Return the decoded response object.
        Failure cases:
        - Missing or expired row returns None; tampering raises CorruptedEnvelopeError.
        Side effects:
        - Read-only SQLite query.
        """
        # Why: Replay needs the original paid answer but must never cross run or graph-step boundaries.
        # How: Match identifiers in SQL, then verify AES-GCM AAD before JSON decoding.
        # Invariant: Expired content is unavailable even if an encrypted row remains on disk.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                """SELECT encrypted_response, expires_at FROM model_response_recovery
                WHERE admission_id = ? AND invocation_id = ? AND run_id = ? AND step_id = ?""",
                (admission_id, invocation_id, run_id, step_id),
            ).fetchone()
        if row is None or datetime.fromisoformat(row[1]) <= datetime.now(timezone.utc):
            return None
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        response = json.loads(self.keyring.decrypt_payload(row[0], aad))
        if not isinstance(response, dict):
            raise CorruptedEnvelopeError("Recovered model response is not an object")
        return response

    def mark_model_response_terminal(self, admission_id: str) -> None:
        """Business purpose: Enable replay only after server confirms terminal settlement.

        Business rules:
        - Only an existing paid response can be marked; caller must hold the server terminal acknowledgement.
        Execution flow:
        1. Update the exact admission row's terminal marker.
        2. Commit with SQLite full durability.
        Failure cases:
        - Missing response or SQLite write failure raises and cannot authorize replay.
        Side effects:
        - Updates one worker-local response row.
        """
        # Why: A local provider response alone is insufficient proof that financial settlement is terminal.
        # How: Gate lookup on a marker written only after the authoritative server acknowledgement.
        # Invariant: Missing rows cannot silently pass as replayable.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA synchronous=FULL")
            result = conn.execute(
                "UPDATE model_response_recovery SET terminal_ack = 1 WHERE admission_id = ?",
                (admission_id,),
            )
            if result.rowcount != 1:
                raise ValueError("No model response exists for terminal acknowledgement")
            conn.commit()

    def update_model_response_before_terminal(
        self, admission_id: str, invocation_id: str, run_id: str, step_id: str,
        response: dict[str, Any],
    ) -> None:
        """Business purpose: Persist a server-owned terminal payment decision in the paid answer.

        Business rules:
        - Only the exact pending admission, invocation, run, and step may be updated.
        - A terminal-marked response cannot be rewritten.
        Execution flow:
        1. Encrypt the updated response with the original row binding.
        2. Compare identities and pending state in a single SQLite update.
        3. Commit before marking the response terminal.
        Failure cases:
        - Identity mismatch or terminal row raises without changing ciphertext.
        Side effects:
        - Replaces ciphertext of one pending worker-local response.
        """
        # Why: The authoritative payment-required bit arrives after settlement but before graph checkpoint.
        # How: CAS-update ciphertext only for the same pending physical call.
        # Invariant: A retry or different admission cannot overwrite the paid answer.
        if not isinstance(response, dict):
            raise ValueError("Updated model response must be an object")
        aad = compute_recovery_aad("MODEL_RESPONSE", admission_id, invocation_id, f"{run_id}:{step_id}")
        encrypted = self.keyring.encrypt_payload(json.dumps(response, sort_keys=True).encode("utf-8"), aad)
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA synchronous=FULL")
            result = conn.execute(
                """UPDATE model_response_recovery SET encrypted_response = ?
                WHERE admission_id = ? AND invocation_id = ? AND run_id = ? AND step_id = ? AND terminal_ack = 0""",
                (encrypted, admission_id, invocation_id, run_id, step_id),
            )
            if result.rowcount != 1:
                raise ValueError("Pending model response identity mismatch")
            conn.commit()

    def get_terminal_model_response(self, run_id: str, step_id: str) -> dict[str, Any] | None:
        """Business purpose: Replay the original paid output for an exact graph step.

        Business rules:
        - Only unexpired rows with a durable terminal server acknowledgement are eligible.
        - The encrypted response remains bound to its admission and physical invocation.
        Execution flow:
        1. Find the single terminal row for run and step.
        2. Decrypt via full identifier binding.
        Failure cases:
        - Missing or expired row returns None; corruption fails closed.
        Side effects:
        - Read-only SQLite access.
        """
        # Why: Graph replay knows its stable run and step but not necessarily the old server invocation ID.
        # How: Resolve a terminal row, then authenticate ciphertext using all persisted identities.
        # Invariant: Pending settlement cannot release an answer into the graph.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                """SELECT admission_id, invocation_id FROM model_response_recovery
                WHERE run_id = ? AND step_id = ? AND terminal_ack = 1""",
                (run_id, step_id),
            ).fetchone()
        if row is None:
            return None
        return self.get_model_response(row[0], row[1], run_id, step_id)

    def get_terminal_model_response_record(self, run_id: str, step_id: str) -> dict[str, Any] | None:
        """Business purpose: Supply the paid response and identities needed for server-authorized graph replay.

        Business rules:
        - A terminal local row is only a candidate; the caller must compare both IDs with server replay.
        Execution flow:
        1. Find the unexpired terminal row for one run and step.
        2. Authenticate and return its response with admission and invocation IDs.
        Failure cases:
        - Missing or expired row returns None; corrupted ciphertext fails closed.
        Side effects:
        - Read-only SQLite access.
        """
        # Why: A local terminal marker cannot stand in for authoritative server settlement state.
        # How: Return both identities so middleware can compare them with NestJS's SETTLED replay.
        # Invariant: Cross-admission or cross-invocation response reuse is forbidden.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                """SELECT admission_id, invocation_id FROM model_response_recovery
                WHERE run_id = ? AND step_id = ? AND terminal_ack = 1""",
                (run_id, step_id),
            ).fetchone()
        if row is None:
            return None
        response = self.get_model_response(row[0], row[1], run_id, step_id)
        if response is None:
            return None
        return {"admissionId": row[0], "invocationId": row[1], "response": response}

    def get_pending_model_response_record(
        self, admission_id: str, invocation_id: str, run_id: str,
    ) -> dict[str, Any] | None:
        """Business purpose: Find an encrypted paid answer during crash settlement recovery.

        Business rules:
        - Require exact admission, physical invocation, and run identifiers.
        - Return only a pending and unexpired response; never mark it terminal here.
        Execution flow:
        1. Read the pending row and its stable graph step.
        2. Authenticate and decode the response for server-owned payment stamping.
        Failure cases:
        - Missing/expired row returns None; ciphertext corruption fails closed.
        Side effects:
        - Read-only SQLite access.
        """
        # Why: The sweeper has a capability envelope but no graph step ID after a worker crash.
        # How: Resolve the step from the exact pending row, then authenticate ciphertext.
        # Invariant: Financial settlement cannot promote an unrelated response.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                """SELECT step_id FROM model_response_recovery
                WHERE admission_id = ? AND invocation_id = ? AND run_id = ? AND terminal_ack = 0""",
                (admission_id, invocation_id, run_id),
            ).fetchone()
        if row is None:
            return None
        response = self.get_model_response(admission_id, invocation_id, run_id, row[0])
        if response is None:
            return None
        return {"stepId": row[0], "response": response}

    def delete_model_response(self, admission_id: str) -> None:
        """Business purpose: Erase a temporary paid response after graph checkpoint acknowledgement.

        Business rules:
        - Delete only the selected admission's encrypted response, never another run's row.
        Execution flow:
        1. Delete the exact row.
        2. Commit the deletion.
        Failure cases:
        - SQLite write failure propagates so cleanup can be retried.
        Side effects:
        - Removes ciphertext from the active SQLite table.
        """
        # Why: Model outputs contain customer data and must not persist beyond their recovery need.
        # How: Erase the selected row once checkpoint persistence is confirmed.
        # Invariant: Deletion never changes server settlement state.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("DELETE FROM model_response_recovery WHERE admission_id = ?", (admission_id,))
            conn.commit()

    def purge_expired_model_responses(self) -> int:
        """Business purpose: Bound retention of encrypted paid answers after lost checkpoints.

        Business rules:
        - Expired content is purged independently of financial admission records.
        Execution flow:
        1. Compare persisted UTC expiry against current UTC time.
        2. Delete expired rows and return the count.
        Failure cases:
        - SQLite failure propagates for operational retry.
        Side effects:
        - Deletes expired ciphertext rows from worker-local SQLite.
        """
        # Why: A worker may never receive checkpoint acknowledgement after a crash.
        # How: Delete ciphertext once its bounded recovery TTL has elapsed.
        # Invariant: Financial receipts and capability reconciliation are unaffected.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            result = conn.execute(
                "DELETE FROM model_response_recovery WHERE expires_at <= ?",
                (datetime.now(timezone.utc).isoformat(),),
            )
            conn.commit()
            return result.rowcount

    def record_in_flight_admission(self, admission: dict[str, Any]) -> None:
        """Business purpose: Encrypt and persist in-flight capability recovery envelope before admission consume.

        Business rules:
        - Capability token must be encrypted using active keyring key with canonical AAD binding.
        - Raw token must never be written in plaintext to disk, WAL, or temp files.
        - Overwrites previous record for identical admission_id if re-admitted.

        Execution flow:
        1. Extract admission ID, invocation ID, and run ID.
        2. Compute canonical AAD binding bytes.
        3. Encrypt JSON payload using keyring.
        4. INSERT OR REPLACE into capability_recovery table with synchronous=FULL.
        5. Commit transaction.

        Failure cases:
        - Keyring encryption errors or SQLite I/O errors abort the operation and fail closed.

        Side effects:
        - Writes encrypted row to SQLite database and WAL file.
        """
        # Why: Preserve capability token across worker crash without exposing plaintext secrets on disk.
        # How: AEAD encrypt with active key and bind to admission/invocation/run identities via AAD.
        # Invariants: Executed strictly BEFORE consume_invocation_admission.
        admission_id = admission["admissionId"]
        invocation_id = admission["invocationId"]
        run_id = admission["runId"]

        aad = compute_recovery_aad("CAPABILITY_RECOVERY", admission_id, invocation_id, run_id)
        payload_bytes = json.dumps(admission, sort_keys=True).encode("utf-8")
        encrypted_json = self.keyring.encrypt_payload(payload_bytes, aad)

        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA synchronous=FULL")
            conn.execute(
                """
                INSERT OR REPLACE INTO capability_recovery (admission_id, invocation_id, run_id, encrypted_envelope)
                VALUES (?, ?, ?, ?)
                """,
                (admission_id, invocation_id, run_id, encrypted_json),
            )
            conn.commit()

    def get_in_flight_admission(self, admission_id: str) -> dict[str, Any] | None:
        """Business purpose: Retrieve and decrypt an in-flight capability envelope by admission ID.

        Business rules:
        - Reads encrypted envelope from SQLite table.
        - Recomputes AAD from stored admission, invocation, and run IDs.
        - Decrypts envelope using keyring; fails closed if tampered or corrupt.

        Execution flow:
        1. Query capability_recovery by admission_id.
        2. If row not found, return None.
        3. Compute AAD binding.
        4. Decrypt payload using keyring.
        5. Parse JSON and return admission dictionary.

        Failure cases:
        - Tampered ciphertext, bad tag, or missing key raises CorruptedEnvelopeError.

        Side effects:
        - Read-only SQLite query; no database state changes.
        """
        # Why: Recover capability envelope during crash recovery or key rotation.
        # How: Authenticate ciphertext and tag against row identities using active or retired key.
        # Invariants: Fails closed on any modification or unauthorized tampering.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                "SELECT admission_id, invocation_id, run_id, encrypted_envelope FROM capability_recovery WHERE admission_id = ?",
                (admission_id,),
            ).fetchone()

        if not row:
            return None

        adm_id, inv_id, run_id, enc_env = row
        aad = compute_recovery_aad("CAPABILITY_RECOVERY", adm_id, inv_id, run_id)
        decrypted_str = self.keyring.decrypt_payload(enc_env, aad)
        return json.loads(decrypted_str)

    def re_encrypt_envelope(self, admission_id: str) -> None:
        """Business purpose: Upgrade historical envelope encrypted with retired key to current active key.

        Business rules:
        - Decrypts record using historical key from retired keyring.
        - Re-encrypts payload using current active key.
        - Enables safe decommissioning of retired keys without data loss.

        Execution flow:
        1. Read and decrypt existing record via get_in_flight_admission().
        2. If present, re-write record via record_in_flight_admission() using active key.

        Failure cases:
        - Unrecognized key identifier or corrupted tag raises CorruptedEnvelopeError.

        Side effects:
        - Updates ciphertext and key ID (kid) in capability_recovery table.
        """
        # Why: Zero-downtime key rotation requires re-encrypting older envelopes before deleting retired keys.
        # How: Decrypt with historical key and re-encrypt with current active key.
        # Invariants: Preserves plaintext integrity and AAD binding.
        admission = self.get_in_flight_admission(admission_id)
        if admission is not None:
            self.record_in_flight_admission(admission)

    def record_usage_evidence(self, invocation_id: str, evidence: dict[str, Any]) -> None:
        """Business purpose: Durably commit token usage evidence for an invocation before settlement.

        Business rules:
        - Records reported input, output, and total token counts for an invocation.
        - Commits to SQLite with synchronous=FULL before calling /internal/billing/usage/settle.
        - Guarantees crash recovery knows exact completed token counts without re-dispatching model.

        Execution flow:
        1. Serialize evidence payload dictionary to JSON.
        2. Open SQLite connection with synchronous=FULL.
        3. INSERT OR REPLACE into invocation_usage_evidence table.
        4. Commit transaction.

        Failure cases:
        - SQLite disk full or permission errors propagate to caller.

        Side effects:
        - Persists token usage record in SQLite table on worker disk.
        """
        # Why: Prevent loss of usage evidence if worker crashes during or right before network settlement call.
        # How: Store token counts in dedicated SQLite table committed to disk.
        # Invariants: Must be durably committed before calling settlement endpoint.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("PRAGMA synchronous=FULL")
            conn.execute(
                """
                INSERT OR REPLACE INTO invocation_usage_evidence (invocation_id, evidence_payload)
                VALUES (?, ?)
                """,
                (invocation_id, json.dumps(evidence, sort_keys=True)),
            )
            conn.commit()

    def get_usage_evidence(self, invocation_id: str) -> dict[str, Any] | None:
        """Business purpose: Read committed usage evidence for a specific invocation ID.

        Business rules:
        - Looks up invocation_usage_evidence by invocation_id.
        - Returns parsed token evidence dictionary or None if absent.

        Execution flow:
        1. Query invocation_usage_evidence by invocation_id.
        2. If row not found, return None.
        3. Deserialize JSON string to dictionary and return.

        Failure cases:
        - SQLite read errors propagate to caller.

        Side effects:
        - Read-only SQLite query; no modifications.
        """
        # Why: Allows crash recovery sweeper to check if model finished and recorded usage before worker crashed.
        # How: Query invocation_usage_evidence table and deserialize payload.
        # Invariants: If present, worker reports COMPLETED; if absent, worker reports OUTCOME_UNKNOWN.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            row = conn.execute(
                "SELECT evidence_payload FROM invocation_usage_evidence WHERE invocation_id = ?",
                (invocation_id,),
            ).fetchone()
        if not row:
            return None
        return json.loads(row[0])

    def remove_admission_recovery(self, admission_id: str) -> None:
        """Business purpose: Remove admission recovery record from accessible set upon verified terminal settlement.

        Business rules:
        - Only invoked when authoritative server returns terminal acknowledgement (settled: true, slotReleased: true).
        - Deletes row from capability_recovery table.
        - Removal from accessible set ensures worker will not re-attempt settlement on reboot.

        Execution flow:
        1. Open SQLite connection with 10s timeout.
        2. Execute DELETE FROM capability_recovery WHERE admission_id = ?.
        3. Commit transaction.

        Failure cases:
        - SQLite write errors propagate to caller.

        Side effects:
        - Removes row from capability_recovery table in worker database.
        """
        # Why: Release local disk resources and prevent duplicate settlement calls after terminal release.
        # How: Execute targeted SQL DELETE by primary key admission_id.
        # Invariants: NEVER called when server response is non-terminal (settled: false).
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            conn.execute("DELETE FROM capability_recovery WHERE admission_id = ?", (admission_id,))
            conn.commit()

    def list_all_admission_ids(self) -> list[str]:
        """Business purpose: List all in-flight admission IDs pending recovery or settlement.

        Business rules:
        - Reads all admission_id primary keys ordered chronologically by created_at.
        - Used by crash recovery sweeper on startup to discover in-flight invocations.

        Execution flow:
        1. Open SQLite connection.
        2. Execute SELECT admission_id FROM capability_recovery ORDER BY created_at.
        3. Return list of admission ID strings.

        Failure cases:
        - SQLite read errors propagate to caller.

        Side effects:
        - Read-only SQLite query; no modifications.
        """
        # Why: Enumerate all unfinished invocations requiring recovery after unexpected worker restart.
        # How: Query primary keys ordered by creation timestamp.
        # Invariants: Returns empty list if no in-flight admissions are stored.
        with sqlite3.connect(self.db_path, timeout=10) as conn:
            rows = conn.execute("SELECT admission_id FROM capability_recovery ORDER BY created_at").fetchall()
        return [r[0] for r in rows]
