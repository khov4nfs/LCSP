"use client";

import { resolveMessage } from "@lcsp/i18n";
import { LoadingText } from "@/components/atoms/loading-text";
import { useHydrated } from "@/components/hooks/use-hydrated";
import { useAuthSettingsProfileQuery } from "@/lib/api/auth-queries";
import { AccountEmailSection } from "./account-email-section";
import { AccountMfaSection } from "./account-mfa-section";
import { SettingsPanelHeading } from "../molecules/settings-panel-heading";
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
      className="h-full overflow-y-auto"
    >
      {/* Put sign-in protection before recovery preferences in both presentation modes. */}
      <div className="@container mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
        <SettingsPanelHeading
          title={resolveMessage(
            props.locale,
            "pages.workspace.settingsHub.sections.security",
          )}
          description={resolveMessage(
            props.locale,
            "pages.workspace.settingsHub.accountSecurity.securityIntro",
          )}
        />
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
            <AccountMfaSection
              key={`mfa-${profile.user_id}`}
              profile={profile}
              readFailed={query.isError}
              readVersion={query.dataUpdatedAt}
              {...props}
            />
            <AccountEmailSection
              key={`email-${profile.user_id}`}
              profile={profile}
              readFailed={query.isError}
              {...props}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
