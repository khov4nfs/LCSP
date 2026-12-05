"use client";

import { resolveMessage } from "@lcsp/i18n";
import { LoadingText } from "@/components/atoms/loading-text";
import { useHydrated } from "@/components/hooks/use-hydrated";
import { useAuthSettingsProfileQuery } from "@/lib/api/auth-queries";
import { AccountEmailSection } from "./account-email-section";
import { AccountMfaSection } from "./account-mfa-section";
import type { AccountSecurityProps } from "../../types/account-security.types";

/**
 * Security tab panel housing recovery email policies and two-factor authentication settings.
 */
export function SecuritySettingsPanel(props: AccountSecurityProps) {
  const query = useAuthSettingsProfileQuery();
  const hydrated = useHydrated();
  const profile = hydrated ? query.data : undefined;

  return (
    <div
      data-component="SecuritySettingsPanel"
      className="h-full space-y-6 overflow-y-auto p-4 sm:p-8"
    >
      {!hydrated || query.isPending ? (
        <p role="status">
          <LoadingText
            text={resolveMessage(
              props.locale,
              "pages.workspace.settingsHub.accountSecurity.loading",
            )}
          />
        </p>
      ) : null}
      {hydrated && query.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {resolveMessage(
            props.locale,
            "pages.workspace.settingsHub.accountSecurity.loadFailed",
          )}
        </p>
      ) : null}
      {profile ? (
        <>
          <AccountEmailSection
            key={`email-${profile.user_id}`}
            profile={profile}
            readFailed={query.isError}
            {...props}
          />
          <AccountMfaSection
            key={`mfa-${profile.user_id}`}
            profile={profile}
            readFailed={query.isError}
            readVersion={query.dataUpdatedAt}
            {...props}
          />
        </>
      ) : null}
    </div>
  );
}
