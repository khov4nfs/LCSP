import {
  SETTINGS_SECTION_IDS,
  type SettingsSectionId,
} from "../types/settings.types";

export const LCSP_OPEN_SETTINGS_EVENT = "lcsp:open-settings";

/**
 * Business purpose: Request opening the workspace Settings modal at a specific section (such as Billing top-up) from nested feature panels.
 *
 * Business rules:
 * - Defaults to the Billing top-up section when no section is passed.
 * - Executes safely as a no-op outside browser DOM contexts.
 *
 * Execution flow:
 * 1. Guard for `window` availability.
 * 2. Dispatch a typed `CustomEvent` carrying `{ section }` on `window`.
 *
 * Failure cases:
 * - Server-side rendering returns cleanly without throwing.
 *
 * Side effects:
 * - Emits a browser window event handled by `AssessmentAppShell`.
 */
export function openSettingsModal(
  section: SettingsSectionId = SETTINGS_SECTION_IDS.billing,
): void {
  // Why: Deeply nested assessment panels live inside CenterContentSlot without direct prop drilling to AssessmentAppShell.
  // How: Broadcast a typed DOM event so the shell opens its shared SettingsModal without navigating away from the assessment.
  // Invariant: Active selection or draft state on the current page stays mounted behind the modal.
  if (typeof window === "undefined") return;
  // Use window.CustomEvent so DOM EventTarget checks accept the event in both browsers and jsdom tests.
  window.dispatchEvent(
    new window.CustomEvent<{ section: SettingsSectionId }>(
      LCSP_OPEN_SETTINGS_EVENT,
      {
        detail: { section },
      },
    ),
  );
}
