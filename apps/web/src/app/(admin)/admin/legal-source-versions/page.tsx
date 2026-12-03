import type { Metadata } from "next";
import { resolveMessage } from "@lcsp/i18n";

import { LegalLibraryVersionsPage } from "@/features/admin/components/organisms/legal-library-versions-page";
import { appLocale } from "@/lib/locale";

export const metadata: Metadata = {
  title: resolveMessage(appLocale, "pages.legalSources.versionListMetadataTitle"),
  description: resolveMessage(
    appLocale,
    "pages.legalSources.versionListMetadataDescription",
  ),
};

export default function LegalSourceVersionsRoute() {
  return <LegalLibraryVersionsPage />;
}
