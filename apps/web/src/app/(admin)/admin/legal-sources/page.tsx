import { redirect } from "next/navigation";

import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "@/features/admin/utils/legal-library-version-overview";

/**
 * Retired Legal Source list route: the single legal library has no source list, so old
 * bookmarks are sent to the Legal Source Version list.
 */
export default function LegalSourcesRoute(): never {
  redirect(LEGAL_LIBRARY_VERSION_LIST_HREF);
}
