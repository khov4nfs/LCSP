// Admission credentials and worker signatures require Node crypto. Keep them
// outside the shared billing entry so the browser can load its schemas.
import { createHash, createHmac } from "node:crypto";
import type { BillableInvocationAdmissionRequest } from "./admission.ts";

/**
 * Business purpose: Calculate a canonical, secret-free SHA-256 fingerprint of an admission request for idempotency.
 * Business rules:
 * - Normalized fields: lowercase provider/model, trimmed strings, stable key ordering.
 * - Invariant to non-semantic formatting or caller property order.
 * Execution flow:
 * 1. Normalize and extract canonical properties.
 * 2. Format as sorted, compact JSON without whitespace.
 * 3. Compute and return SHA-256 hex digest.
 * Failure cases:
 * - Throws Error if required fields (admissionRequestId, runId, logicalOperationId) are missing.
 * Side effects:
 * - Pure computation; no external I/O.
 */
export function computeAdmissionRequestFingerprint(
  input: BillableInvocationAdmissionRequest,
): string {
  const normalized = {
    admissionRequestId: input.admissionRequestId.trim(),
    agentRole: input.agentRole.trim(),
    assessmentId: input.assessmentId?.trim() ?? null,
    attemptOrdinal: input.attemptOrdinal,
    executionLeaseToken: input.executionLeaseToken?.trim() ?? null,
    inputTokensUpperBound: input.inputTokensUpperBound ?? null,
    logicalOperationId: input.logicalOperationId.trim(),
    operationType: input.operationType.trim(),
    outputTokensUpperBound: input.outputTokensUpperBound ?? null,
    preparationRunId: input.preparationRunId?.trim() ?? null,
    requestedModel: input.requestedModel.trim(),
    requestedProvider: input.requestedProvider.trim().toLowerCase(),
    runId: input.runId.trim(),
  };

  const canonicalJson = JSON.stringify(
    normalized,
    Object.keys(normalized).sort(),
  );
  return createHash("sha256").update(canonicalJson).digest("hex");
}

/**
 * Business purpose: Derive a high-entropy, deterministic capability secret for worker admission and recovery.
 * Business rules:
 * - Uses HMAC-SHA256 with server master secret over admissionRequestId, requestFingerprint, and invocationId.
 * - Enables identical recovery upon lost-response retries without storing plaintext secret in the database.
 * Execution flow:
 * 1. Validate non-empty inputs.
 * 2. Hash payload with HMAC-SHA256 using server master key.
 * 3. Return 64-character hexadecimal capability secret string.
 * Failure cases:
 * - Throws Error if serverSecret or any input identifier is empty or whitespace.
 * Side effects:
 * - Pure cryptographic HMAC calculation; no side effects.
 */
export function deriveAdmissionCapabilitySecret(
  serverSecret: string,
  admissionRequestId: string,
  requestFingerprint: string,
  invocationId: string,
): string {
  if (!serverSecret || !serverSecret.trim()) {
    throw new Error("Server master secret must not be empty");
  }
  if (
    !admissionRequestId?.trim() ||
    !requestFingerprint?.trim() ||
    !invocationId?.trim()
  ) {
    throw new Error(
      "Capability derivation requires non-empty requestId, fingerprint, and invocationId",
    );
  }

  const payload = `${admissionRequestId.trim()}:${requestFingerprint.trim()}:${invocationId.trim()}`;
  return createHmac("sha256", serverSecret.trim())
    .update(payload)
    .digest("hex");
}

/**
 * Business purpose: Compute the SHA-256 digest of a capability secret for persistence and CAS matching.
 * Business rules:
 * - Only the 64-character hex digest is stored in PostgreSQL (`BillableInvocationAdmission.capabilityDigest`).
 * - Raw capability secrets are never stored at rest in the database.
 * Execution flow:
 * 1. Hash the capability secret string with SHA-256.
 * 2. Return 64-character hexadecimal digest string.
 * Failure cases:
 * - Throws Error if capabilitySecret is empty or whitespace.
 * Side effects:
 * - Pure cryptographic hash calculation; no side effects.
 */
export function deriveAdmissionCapabilityDigest(
  capabilitySecret: string,
): string {
  if (!capabilitySecret || !capabilitySecret.trim()) {
    throw new Error("Capability secret must not be empty");
  }
  return createHash("sha256").update(capabilitySecret.trim()).digest("hex");
}

/**
 * Business purpose: Calculate a valid HMAC signature for worker pre-socket error claims.
 * Business rules:
 * - Worker signs failure details using its capabilityToken.
 * - Used in acceptance testing to prove that even a 100% cryptographically valid worker-signed
 *   HMAC is still rejected for IN_FLIGHT invocations (ADR-028 Line 94).
 * Execution flow:
 * 1. Normalize payload string: admissionId:invocationId:failureCategory:clientTimestamp.
 * 2. Hash payload with HMAC-SHA256 using capabilityToken as secret.
 * 3. Return 64-character hexadecimal digest.
 * Failure cases:
 * - Throws Error if capabilityToken or identifiers are empty.
 * Side effects:
 * - Pure computation; no external I/O.
 */
export function computeWorkerPreSocketRejectionHmac(
  capabilityToken: string,
  admissionId: string,
  invocationId: string,
  failureCategory: string,
  clientTimestamp: string,
): string {
  if (!capabilityToken || !admissionId || !invocationId) {
    throw new Error(
      "Missing required parameters for worker pre-socket HMAC computation",
    );
  }
  const payload = `${admissionId}:${invocationId}:${failureCategory}:${clientTimestamp}`;
  return createHmac("sha256", capabilityToken).update(payload).digest("hex");
}
