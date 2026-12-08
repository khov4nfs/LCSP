import { redirect } from "next/navigation";

import { LEGAL_LIBRARY_VERSION_LIST_HREF } from "@/features/admin/utils/legal-library-version-overview";

/**
 * Retired Legal Source detail route: the single legal library has no source detail, so old
 * bookmarks of any source are sent to the Legal Source Version list.
 */
export default function LegalSourceDetailRoute(): never {
  redirect(LEGAL_LIBRARY_VERSION_LIST_HREF);
}
