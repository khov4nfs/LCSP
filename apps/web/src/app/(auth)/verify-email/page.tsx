import type { Metadata } from "next";

import { AuthShell } from "@/features/auth/components/organisms/auth-shell";
import { VerifyEmailForm } from "@/features/auth/components/organisms/verify-email-form";
import { getAuthPageMetadata } from "@/features/auth/utils/get-auth-page-metadata";

// Derive metadata per request so active locale cookies isolate English and Vietnamese visits.
export async function generateMetadata(): Promise<Metadata> {
  return getAuthPageMetadata(
    "pages.verifyEmail.metadataTitle",
    "pages.verifyEmail.metadataDescription",
  );
}

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; email?: string; sent?: string }>;
}) {
  const params = await searchParams;

  return (
    <AuthShell homeLabelKey="pages.verifyEmail.homeAriaLabel">
      <VerifyEmailForm
        token={params.token ?? ""}
        initialEmail={params.email ?? ""}
        sent={params.sent === "1"}
      />
    </AuthShell>
  );
}
