// API normalization and Web/PDF presentation share the same reviewed control set.
import { revealHiddenText } from "@lcsp/contracts/shared";
export { revealHiddenText } from "@lcsp/contracts/shared";

/**
 * Business purpose: Provide a stable human answer for fact acceptance.
 * Business rules: Preserve wording and encoded strings, without decoding or removing directives.
 * Execution flow: 1. Canonicalize Unicode and line endings. 2. Reveal selected hidden controls.
 * Failure cases: Empty text stays empty; validation remains the caller's responsibility.
 * Side effects: Pure transformation; the original answer remains available for audit.
 */
export const normalizeAnswerText = (text: string): string =>
  revealHiddenText(text.normalize("NFC").replace(/\r\n?/gu, "\n"));
