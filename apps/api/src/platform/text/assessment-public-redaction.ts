import { isPersonalDataField } from "./privacy-rules.js";
import { redactSensitiveText } from "../runtime-events/agent-stream-sanitizer.js";

// Share field classification with stream and source-text projections.
import { isCredentialField } from "./credential-fields.js";

/**
 * Business purpose: Return safe JSON views of assessment evidence and results.
 * Business rules:
 * - Preserve record keys, arrays, identifiers and numeric metadata while redacting supported sensitive values.
 * - Callers validate immutable originals before projecting and hash the exported projection afterwards.
 * Execution flow:
 * 1. Redact strings. 2. Copy arrays and records recursively with field-name context.
 * Failure cases:
 * - Inputs must be JSON data from the caller's validated projection, without cycles or class instances.
 * Side effects:
 * - Pure copy; never updates stored evidence, original hashes or audit history.
 */
export function redactAssessmentPublicValue<T>(value: T, fieldName = ""): T {
  // Numeric identity fields require the same protection as strings; unrelated counters keep their type.
  if (typeof value === "number" && isPersonalDataField(fieldName)) {
    return "[REDACTED_PERSONAL_DATA]" as T;
  }
  if (typeof value === "string") {
    return (
      isCredentialField(fieldName)
        ? "[REDACTED]"
        : redactSensitiveText(value, fieldName)
    ) as T;
  }
  if (Array.isArray(value)) {
    // Array elements remain unknown until recursively checked; never propagate implicit any.
    return value.map((item: unknown) =>
      redactAssessmentPublicValue(item, fieldName),
    ) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        redactAssessmentPublicValue(item, key),
      ]),
    ) as T;
  }
  return value;
}
