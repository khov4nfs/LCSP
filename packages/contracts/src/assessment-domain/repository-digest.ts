import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Business purpose: Give repository evidence and its cache keys the same digest across browser, API, and worker validation.
 * Business rules:
 * - Callers own canonicalization. The digest must match the existing SHA-256 of canonical UTF-8 JSON.
 * - Schema refinements verify digests synchronously while parsing saved assessment data.
 * Execution flow:
 * 1. Encode the canonical JSON as UTF-8 and hash those bytes with SHA-256.
 * 2. Return the digest as lowercase hexadecimal with the existing algorithm prefix.
 * Failure cases:
 * - Invalid repository content is rejected by the calling schemas before hashing.
 * Side effects:
 * - Pure computation. Performs no I/O and uses no credentials.
 */
export function hashCanonicalRepositoryJson(canonicalJson: string): string {
  // Node and browser validators must agree byte for byte with stored digests.
  return `sha256:${bytesToHex(sha256(utf8ToBytes(canonicalJson)))}`;
}
