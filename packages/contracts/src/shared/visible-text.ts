// Reveal a bounded set of controls while preserving tabs, newlines, script joiners and accents.
const HIDDEN_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/gu;

/**
 * Business purpose: Make nonprinting controls visible to reviewers and agents.
 * Business rules:
 * - Preserve ordinary Unicode text, meaningful whitespace and script joiners.
 * Execution flow:
 * 1. Replace selected controls with their visible Unicode identifier.
 * Failure cases:
 * - Empty text remains empty and other Unicode characters are preserved.
 * Side effects:
 * - Pure transformation of the display string without changing source evidence.
 */
export const revealHiddenText = (text: string): string =>
  text.replace(HIDDEN_CONTROLS, (character) =>
    `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`,
  );
