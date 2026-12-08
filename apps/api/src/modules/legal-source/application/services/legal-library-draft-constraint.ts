import { isRecord } from "@lcsp/contracts/shared";
import { Prisma } from "@prisma/client";

// These are the PostgreSQL constraint identities for version labels and the partial draft index.
const DRAFT_CREATION_CONSTRAINTS = new Set<unknown>([
  "LegalSourceVersion_version_key",
  "LegalSourceVersion_single_draft_key",
]);

/**
 * Business purpose: Recognize conflicts on the two version constraints during draft creation.
 *
 * Business rules:
 * - Admin and worker draft creation recognize the same version-label and single-draft P2002 conflicts.
 * - Copy, structural index, and audit conflicts retain their original meaning.
 *
 * Execution flow:
 * 1. Check the Prisma error class and reject conflicts attributed to another model.
 * 2. Match the exact version constraint through Prisma's target or PostgreSQL adapter metadata.
 *
 * Failure cases:
 * - Unrelated or unidentified constraints return false so the caller rethrows the error unchanged.
 *
 * Side effects:
 * - None: the helper only classifies the error.
 */
export function isDraftCreationRace(error: unknown): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002" ||
    !error.meta
  ) {
    return false;
  }
  const { modelName, target, driverAdapterError } = error.meta;
  if (typeof modelName === "string" && modelName !== "LegalSourceVersion") {
    return false;
  }
  if (DRAFT_CREATION_CONSTRAINTS.has(target)) return true;
  // A plain version field identifies the index only when Prisma also identifies the version model.
  if (
    modelName === "LegalSourceVersion" &&
    Array.isArray(target) &&
    target.length === 1 &&
    target[0] === "version"
  ) {
    return true;
  }
  // Prisma 7 places the PostgreSQL constraint name in driver metadata, including for expression indexes.
  const cause = isRecord(driverAdapterError) ? driverAdapterError.cause : null;
  return (
    isRecord(cause) &&
    cause.kind === "UniqueConstraintViolation" &&
    isRecord(cause.constraint) &&
    DRAFT_CREATION_CONSTRAINTS.has(cause.constraint.index)
  );
}
