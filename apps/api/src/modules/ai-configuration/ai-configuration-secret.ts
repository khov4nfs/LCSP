import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Business purpose: Encrypt one provider API key before it reaches persistent configuration.
 * Business rules:
 * - The external master key must be exactly 32 bytes encoded as 64 hexadecimal characters.
 * Execution flow: 1. Validate key. 2. Generate nonce. 3. Bind connection identity. 4. Encrypt and encode.
 * Failure cases:
 * - Missing or malformed master key rejects configuration without exposing the provider key.
 * Side effects:
 * - Uses cryptographic randomness; performs no persistence or network calls.
 */
export function encryptAiKey(
  secret: string,
  connectionId: string,
  masterKey: string,
): string {
  // Each envelope gets a fresh nonce; AAD prevents copying a credential onto another connection.
  if (!/^[a-fA-F0-9]{64}$/.test(masterKey))
    throw new Error("AI configuration encryption key is missing or invalid");
  const nonce = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(masterKey, "hex"),
    nonce,
  );
  cipher.setAAD(Buffer.from(connectionId));
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString(
    "base64",
  );
}

/**
 * Business purpose: Recover a provider key only for the internal runtime boundary.
 * Business rules:
 * - Authenticated encryption must match both the master key and connection identity.
 * Execution flow: 1. Validate key/envelope. 2. Apply nonce, AAD and tag. 3. Decrypt.
 * Failure cases:
 * - Corrupt or swapped data produces a generic error with no plaintext or ciphertext details.
 * Side effects:
 * - Returns a secret to its trusted caller; does not log it.
 */
export function decryptAiKey(
  envelope: string,
  connectionId: string,
  masterKey: string,
): string {
  // Error masking keeps authentication failures from exposing stored credential material.
  try {
    if (!/^[a-fA-F0-9]{64}$/.test(masterKey)) throw new Error();
    const raw = Buffer.from(envelope, "base64");
    if (raw.length < 29) throw new Error();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(masterKey, "hex"),
      raw.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(connectionId));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    throw new Error("Invalid AI credential");
  }
}
