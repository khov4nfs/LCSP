import type { Metadata } from "next";
import { resolveMessage } from "@lcsp/i18n";

import { LegalDiscoveryPage } from "@/features/legal-discovery/components/organisms/legal-discovery-page";
import { appLocale } from "@/lib/locale";

export const metadata: Metadata = {
  title: resolveMessage(appLocale, "pages.legalDiscovery.metadataTitle"),
  description: resolveMessage(appLocale, "pages.legalDiscovery.metadataDescription"),
};

export default function LegalDiscoveryRoute() {
  return <LegalDiscoveryPage />;
}
