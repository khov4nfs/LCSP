"use client";

import { useState } from "react";
import { resolveMessage } from "@lcsp/i18n";
import { LoadingText } from "@/components/atoms/loading-text";
import { useHydrated } from "@/components/hooks/use-hydrated";
import { useAuthSettingsProfileQuery } from "@/lib/api/auth-queries";
import { AccountOAuthSection } from "./account-oauth-section";
import { SessionSettingsSection } from "./session-settings-section";
import { SettingsPanelHeading } from "../molecules/settings-panel-heading";
import type { AccountSecurityProps } from "../../types/account-security.types";

/**
 * Account tab with linked identities and sessions, plus the full-pane Google linking flow.
 */
export function AccountSettingsPanel(props: AccountSecurityProps) {
  const query = useAuthSettingsProfileQuery();
  const hydrated = useHydrated();
  const profile = hydrated ? query.data : undefined;
  // Why: When Figma 118 Link Google flow is active, hide Sessions so the link panel owns the right pane.
  const [isGoogleLinkFlowActive, setIsGoogleLinkFlowActive] = useState(false);

  return (
    <div
      data-component="AccountSettingsPanel"
      className="h-full overflow-y-auto"
    >
      {/* Keep the account overview compact and give Google linking the pane when it opens. */}
      <div className="@container mx-auto max-w-4xl space-y-5 p-4 sm:p-8">
        {!isGoogleLinkFlowActive ? (
          <SettingsPanelHeading
            title={resolveMessage(
              props.locale,
              "pages.workspace.settingsHub.sections.account",
            )}
            description={resolveMessage(
              props.locale,
              "pages.workspace.settingsHub.accountSecurity.accountIntro",
            )}
          />
        ) : null}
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
            <AccountOAuthSection
              key={`oauth-${profile.user_id}`}
              profile={profile}
              locale={props.locale}
              onReauthenticate={props.onReauthenticate}
              oauthLinkResult={props.oauthLinkResult}
              onDismissResult={props.onDismissResult}
              onLinkFlowActiveChange={setIsGoogleLinkFlowActive}
            />
          </>
        ) : null}
        {!isGoogleLinkFlowActive ? <SessionSettingsSection {...props} /> : null}
      </div>
    </div>
  );
}
