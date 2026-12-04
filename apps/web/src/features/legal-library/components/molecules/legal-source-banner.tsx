import type { MessageKey } from "@lcsp/i18n";

import { legalLibraryVersionLabel } from "@/features/admin/utils/legal-library-version-overview";
import { resolveAppMessage } from "@/lib/i18n";

const t = (key: string) =>
  resolveAppMessage(`pages.legalLibrary.${key}` as MessageKey);

/**
 * Business purpose: Show which legal source version the library is currently serving (Figma `25` banner `Active legal source version`), so a customer always knows which edition of the law an assessment would be checked against.
 * Business rules:
 * - The legal library is a single version line, so the active version is identified by its short version label alone; no Legal Source name is shown.
 * - The stored version label is not rewritten; only a library or legacy source prefix is hidden.
 * - The note states that document metadata and provisions keep their original source.
 * Execution flow:
 * 1. Render the label and the short version label.
 * 2. Render the note.
 * Failure cases:
 * - A label without a recognizable prefix is shown as stored.
 * Side effects:
 * - Pure presentation.
 */
export function LegalSourceBanner({ version }: { version: string }) {
  return (
    <section
      data-slot="legal-source-banner"
      className="space-y-1 rounded-2xl bg-linear-to-r from-bento-from to-bento-to px-5 py-4 text-bento-foreground shadow-xs"
    >
      <p className="text-sm">{t("bannerLabel")}</p>
      <p className="text-3xl leading-tight font-semibold text-bento-heading">
        {legalLibraryVersionLabel(version)}
      </p>
      {/* Why: Omit the secondary bannerNote line per UI cleanup request. */}
    </section>
  );
}
