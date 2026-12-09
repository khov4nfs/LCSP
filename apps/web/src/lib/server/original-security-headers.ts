/**
 * Business purpose: Make sure an original legal document that is HTML can never run script in the application's own
 * origin when a user opens it, whichever source it was imported from.
 *
 * Business rules:
 * - An HTML original is delivered with a sandbox policy (no scripts, no access to the application's cookies or
 *   storage); other media types need no extra policy.
 *
 * Execution flow:
 * 1. Look at the declared content type and return the extra security headers, if any.
 *
 * Failure cases:
 * - None thrown; a missing content type adds nothing.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
export function originalSecurityHeaders(contentType: string | null | undefined): Record<string, string> {
  return /^\s*text\/html\b/iu.test(contentType ?? "") ? { "content-security-policy": "sandbox" } : {};
}
