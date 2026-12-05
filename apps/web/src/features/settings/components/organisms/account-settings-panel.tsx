"use client";

import { useState } from "react";
import { resolveMessage } from "@lcsp/i18n";
import { LoadingText } from "@/components/atoms/loading-text";
import { useHydrated } from "@/components/hooks/use-hydrated";
import { Separator } from "@/components/ui/separator";
import { useAuthSettingsProfileQuery } from "@/lib/api/auth-queries";
import { AccountOAuthSection } from "./account-oauth-section";
import { SessionSettingsSection } from "./session-settings-section";
import type { AccountSecurityProps } from "../../types/account-security.types";

/**
 * Account tab panel matching Figma 30 (Sessions + Linked identities) and Figma 118 (full-pane Google linking).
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
          {!isGoogleLinkFlowActive ? (
            <>
              <SessionSettingsSection {...props} />
              <Separator />
            </>
          ) : null}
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
      ) : !isGoogleLinkFlowActive ? (
        <SessionSettingsSection {...props} />
      ) : null}
    </div>
  );
}
