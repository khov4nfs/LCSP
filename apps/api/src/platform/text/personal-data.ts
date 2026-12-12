import { isPersonalDataField } from "./privacy-rules.js";
import { isCredentialField } from "./credential-fields.js";
// These deterministic patterns match the phone formats supported by worker governance.
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const INTERNATIONAL_PHONE =
  /(?<![\w])\+[1-9](?:[ ()-]*[0-9]){7,14}(?![ ()-]*[0-9])/g;
const PHONE_FIELD =
  /^(?:phone(?:number)?|mobile|tel|telephone|sdt|sodienthoai)$/i;
const LABELED_PHONE =
  /(?:\b|\\[nrt])(?:phone(?:_number)?|mobile|tel(?:ephone)?|sdt|so_dien_thoai)\b(?:\\*["'])?\s*[:=]\s*\\*["'](?<value>\+?[0-9][0-9 ()-]{6,24}[0-9])\\*["']/gi;
// Serialized source escapes quotes and newlines. Replace values without changing JSON separators.
const SERIALIZED_CREDENTIAL =
  /(?:\b|\\[nrt])(?:api_key|key|token|secret|password|credential|auth)\b(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?(?<value>[A-Za-z0-9._~+/=-]{12,})/gi;

/**
 * Business purpose: Hide supported customer contacts and serialized credentials in public text.
 * Business rules:
 * - Local phone numbers require an explicit field name and eight to fifteen digits.
 * - Preserve line boundaries and replace only detected values in structured source.
 * Execution flow:
 * 1. Handle a named phone field. 2. Replace email, international phones and labelled source values.
 * Failure cases:
 * - Unsupported PII formats remain outside these deterministic detectors.
 * Side effects:
 * - Pure text projection without changing persisted evidence or source files.
 */
export function redactPersonalDataText(value: string, fieldName = ""): string {
  // Explicit personal fields are redacted even when their value has no recognizable format.
  if (isPersonalDataField(fieldName)) return "[REDACTED_PERSONAL_DATA]";
  const digits = value.replace(/[^0-9]/g, "").length;
  if (
    PHONE_FIELD.test(fieldName.replace(/[_-]/g, "")) &&
    /^[+0-9 ()-]+$/.test(value) &&
    digits >= 8 &&
    digits <= 15
  ) {
    return "[REDACTED_PHONE_NUMBER]";
  }
  return value
    .replace(EMAIL, "[REDACTED_EMAIL]")
    .replace(INTERNATIONAL_PHONE, "[REDACTED_PHONE_NUMBER]")
    .replace(LABELED_PHONE, (match: string, ...args: unknown[]) => {
      const groups = args.at(-1) as { value: string };
      const count = groups.value.replace(/[^0-9]/g, "").length;
      return count >= 8 && count <= 15
        ? match.replace(groups.value, "[REDACTED_PHONE_NUMBER]")
        : match;
    })
    .replace(SERIALIZED_CREDENTIAL, (match: string, ...args: unknown[]) => {
      const groups = args.at(-1) as { value: string };
      return match.replace(groups.value, "[REDACTED]");
    });
}

// Capture quoted credential literals including cookie separators; preserve escaped JSON delimiters.
const CREDENTIAL_LITERAL =
  /(?:\b|\\[nrt])([A-Za-z_][A-Za-z0-9_-]*)(?:\\*["'])?\s*[:=]\s*(\\*)(["'])([^"\\'\r\n]*?)\2\3/g;

// Unquoted env literals use the same explicit aliases; dynamic expressions remain untouched.
const CREDENTIAL_UNQUOTED =
  /(?:\b|\\[nrt])([A-Za-z_][A-Za-z0-9_-]*)\s*[:=]\s*([A-Za-z0-9._~+/=-]{12,})(?=$|[\s,;}\\])/g;

/**
 * Business purpose: Hide credential literal values in source and serialized excerpts.
 * Business rules:
 * - Classify complete field names and preserve quotes, newlines and operational metadata.
 * Execution flow:
 * 1. Find quoted assignments. 2. Replace the captured literal only for credential fields.
 * Failure cases:
 * - Dynamic expressions and unsupported literal formats remain outside this detector.
 * Side effects:
 * - Pure string projection; never edits original source.
 */
export function redactCredentialLiterals(value: string): string {
  const quoted = value.replace(
    CREDENTIAL_LITERAL,
    (match, field: string, slash: string, quote: string, literal: string) => {
      if (!isCredentialField(field)) return match;
      const endingLength = slash.length + quote.length;
      return (
        match.slice(0, match.length - endingLength - literal.length) +
        "[REDACTED]" +
        match.slice(-endingLength)
      );
    },
  );
  return quoted.replace(
    CREDENTIAL_UNQUOTED,
    (match, field: string, literal: string) =>
      isCredentialField(field)
        ? match.slice(0, -literal.length) + "[REDACTED]"
        : match,
  );
}
