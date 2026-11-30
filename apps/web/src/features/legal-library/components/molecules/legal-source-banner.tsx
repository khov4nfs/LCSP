import type { MessageKey } from "@lcsp/i18n";

import { resolveAppMessage } from "@/lib/i18n";

const t = (key: string) =>
  resolveAppMessage(`pages.legalLibrary.${key}` as MessageKey);

/**
 * Business purpose: Show which legal source version the library is currently serving (Figma `25` banner `Active legal source version`), so a customer always knows which edition of the law an assessment would be checked against.
 * Business rules:
 * - The version and source name are the ones recorded on the active legal source version; nothing is rewritten.
 * - The note states that document metadata and provisions keep their original source.
 * Execution flow:
 * 1. Render the label and the version.
 * 2. Render the source name and the note.
 * Failure cases:
 * - A missing source name omits that line without error.
 * Side effects:
 * - Pure presentation.
 */
export function LegalSourceBanner({
  version,
  sourceName,
}: {
  version: string;
  sourceName?: string | null;
}) {
  return (
    <section
      data-slot="legal-source-banner"
      className="space-y-1 rounded-2xl bg-linear-to-r from-bento-from to-bento-to px-5 py-4 text-bento-foreground shadow-xs"
    >
      <p className="text-sm">{t("bannerLabel")}</p>
      <p className="text-3xl leading-tight font-semibold text-bento-heading">
        {version}
      </p>
      <p className="text-sm">
        {sourceName ? `${t("sourceNameLabel")}: ${sourceName} · ` : ""}
        {t("bannerNote")}
      </p>
    </section>
  );
}
