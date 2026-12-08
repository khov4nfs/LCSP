import type { Metadata } from "next";

import { getAuthPageMetadata } from "@/features/auth/utils/get-auth-page-metadata";
import { SignInPage as AuthSignInPage } from "@/features/auth/components/organisms/sign-in-page";

// Resolve document metadata from the same request locale forwarded to the auth shell.
export async function generateMetadata(): Promise<Metadata> {
  return getAuthPageMetadata(
    "pages.signIn.metadataTitle",
    "pages.signIn.metadataDescription",
  );
}

// Keep the search parameter contract local so clean workspace checks do not depend on Next-generated route globals.
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ oauth?: string; verified?: string }>;
}) {
  const { oauth, verified } = await searchParams;

  // Render a generic localized notice only for known status markers; never surface callback details.
  return (
    <AuthSignInPage
      oauthFailure={oauth === "failed"}
      emailVerified={verified === "1"}
    />
  );
}
