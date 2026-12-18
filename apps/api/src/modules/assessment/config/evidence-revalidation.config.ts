/** Environment variable that lowers or raises the per-file size cap used while re-locating evidence in a newer commit. */
export const EVIDENCE_REVALIDATION_MAX_FILE_BYTES_ENV =
  "LCSP_EVIDENCE_REVALIDATION_MAX_FILE_BYTES";

/** Source files larger than this are not rebound: the rule is re-investigated instead of scanning a huge file. */
export const DEFAULT_EVIDENCE_REVALIDATION_MAX_FILE_BYTES = 1_048_576;

const HARD_MAX_FILE_BYTES = 8 * 1_048_576;

/**
 * Business purpose: Give evidence rebinding one operator-controlled bound on how large a source file it will read and scan.
 * Business rules:
 * - A missing or malformed value uses the default; a value is clamped to [1, 8 MiB] so a typo can neither disable the
 *   guard nor allow unbounded reads.
 * Execution flow:
 * 1. Read the environment value, parse it as an integer and clamp it.
 * Failure cases:
 * - Never throws; invalid input falls back to the default.
 * Side effects:
 * - Reads process environment only.
 */
export function currentEvidenceRevalidationMaxFileBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[EVIDENCE_REVALIDATION_MAX_FILE_BYTES_ENV];
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_EVIDENCE_REVALIDATION_MAX_FILE_BYTES;
  }
  return Math.min(parsed, HARD_MAX_FILE_BYTES);
}
