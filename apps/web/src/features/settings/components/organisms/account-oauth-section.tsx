"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { AlertCircleIcon, Link2Icon } from "lucide-react";
import { SettingsSectionHeading } from "../molecules/settings-section-heading";
import { toast } from "sonner";
import { OAUTH_LINK_QUERY_RESULTS } from "@lcsp/contracts/auth";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { AuthSettingsProfile } from "@/lib/api/auth-client";
import { useLinkedOAuthIdentitiesQuery } from "@/lib/api/auth-queries";
import { apiQueryKeys } from "@/lib/api/query-keys";
import { formatLocaleDate } from "@/lib/date-format";
import {
  ASSOCIATION_RESULT_VARIANTS,
  type AssociationResultVariant,
} from "../molecules/association-result";
import { LinkedIdentityRow } from "../molecules/linked-identity-row";
import { GoogleAccountLinkPanel } from "./google-account-link-panel";

export type AccountOAuthSectionProps = {
  profile: AuthSettingsProfile;
  locale: Locale;
  onReauthenticate: (mfaRequired: boolean) => Promise<boolean>;
  oauthLinkResult?: string | null;
  onDismissResult?: () => void;
  onLinkFlowActiveChange?: (active: boolean) => void;
};

/**
 * Business purpose: Manage third-party OAuth account linking (e.g. Google) for the current LCSP account.
 */
export function AccountOAuthSection({
  profile,
  locale,
  onReauthenticate,
  oauthLinkResult: controlledResult,
  onDismissResult,
  onLinkFlowActiveChange,
}: AccountOAuthSectionProps) {
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const query = useLinkedOAuthIdentitiesQuery();
  const { data: identities = [], isPending, isError, refetch } = query;

  const [isConnecting, setIsConnecting] = useState(false);
  const [isLinkPanelOpen, setIsLinkPanelOpen] = useState(false);
  const [isDismissed, setIsDismissed] = useState(false);
  // Why: Capture oauth_link in state before replaceState strips it from the URL so Conflict/Cancelled/Linked cards persist.
  const [capturedResult, setCapturedResult] = useState<string | null>(
    () => controlledResult ?? searchParams?.get("oauth_link") ?? null,
  );
  const processedParam = useRef<string | null>(null);

  const t = useCallback(
    (key: MessageKey) => resolveMessage(locale, key),
    [locale],
  );

  const handleDismissResult = useCallback(() => {
    setIsDismissed(true);
    setCapturedResult(null);
    setIsLinkPanelOpen(false);
    setIsConnecting(false);
    onDismissResult?.();
  }, [onDismissResult]);

  const googleIdentity = identities.find(
    (id) => id.provider.toLowerCase() === "google",
  );
  const isGoogleConnected = Boolean(googleIdentity);

  const urlOrPropResult =
    controlledResult ?? searchParams?.get("oauth_link") ?? null;
  const [prevUrlOrPropResult, setPrevUrlOrPropResult] =
    useState(urlOrPropResult);
  if (urlOrPropResult !== prevUrlOrPropResult) {
    setPrevUrlOrPropResult(urlOrPropResult);
    if (urlOrPropResult) {
      setCapturedResult(urlOrPropResult);
      setIsDismissed(false);
    }
  }
  const activeResult = urlOrPropResult ?? capturedResult;

  useEffect(() => {
    if (!activeResult || processedParam.current === activeResult) {
      return;
    }
    processedParam.current = activeResult;

    void queryClient.invalidateQueries({
      queryKey: apiQueryKeys.auth.oauthIdentities(),
    });

    if (activeResult === OAUTH_LINK_QUERY_RESULTS.sessionExpired) {
      toast.error(
        t("pages.workspace.settingsHub.connectedAccounts.sessionExpiredToast"),
      );
    } else if (activeResult === OAUTH_LINK_QUERY_RESULTS.cancelled) {
      toast.info(
        t("pages.workspace.settingsHub.connectedAccounts.cancelledToast"),
      );
    } else if (activeResult === OAUTH_LINK_QUERY_RESULTS.conflict) {
      toast.error(
        t("pages.workspace.settingsHub.connectedAccounts.conflictToast"),
      );
    } else if (activeResult === OAUTH_LINK_QUERY_RESULTS.alreadyLinked) {
      toast.info(
        t("pages.workspace.settingsHub.connectedAccounts.alreadyLinkedToast"),
      );
    } else if (activeResult === OAUTH_LINK_QUERY_RESULTS.failed) {
      toast.error(
        t("pages.workspace.settingsHub.connectedAccounts.failedToast"),
      );
    } else if (activeResult === OAUTH_LINK_QUERY_RESULTS.success) {
      toast.success(
        t("pages.workspace.settingsHub.connectedAccounts.successToast"),
      );
    }

    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("oauth_link")) {
        url.searchParams.delete("oauth_link");
        window.history.replaceState(null, "", url.toString());
      }
    }
  }, [activeResult, queryClient, t]);

  /**
   * Business purpose: Start Google OAuth account linking after verifying account security.
   */
  async function handleConnectGoogle() {
    if (isConnecting || isGoogleConnected) return;

    setIsConnecting(true);
    try {
      const authenticated = await onReauthenticate(profile.mfa_enrolled);
      if (!authenticated) {
        setIsConnecting(false);
        return;
      }

      window.location.assign("/api/auth/oauth/link/start?provider=google");
    } catch {
      setIsConnecting(false);
    }
  }

  function resolveResultVariant(): AssociationResultVariant | null {
    if (isConnecting) {
      return ASSOCIATION_RESULT_VARIANTS.pending;
    }
    if (!activeResult || isDismissed) {
      return null;
    }
    if (
      (activeResult === OAUTH_LINK_QUERY_RESULTS.success ||
        activeResult === OAUTH_LINK_QUERY_RESULTS.alreadyLinked) &&
      isGoogleConnected
    ) {
      return ASSOCIATION_RESULT_VARIANTS.linked;
    }
    if (activeResult === OAUTH_LINK_QUERY_RESULTS.conflict) {
      return ASSOCIATION_RESULT_VARIANTS.conflict;
    }
    if (activeResult === OAUTH_LINK_QUERY_RESULTS.cancelled) {
      return ASSOCIATION_RESULT_VARIANTS.cancelled;
    }
    if (
      activeResult === OAUTH_LINK_QUERY_RESULTS.failed ||
      activeResult === OAUTH_LINK_QUERY_RESULTS.sessionExpired
    ) {
      return ASSOCIATION_RESULT_VARIANTS.error;
    }
    return null;
  }

  const resultVariant = resolveResultVariant();
  const showLinkPanel =
    isLinkPanelOpen || isConnecting || Boolean(resultVariant);

  useEffect(() => {
    onLinkFlowActiveChange?.(showLinkPanel);
  }, [onLinkFlowActiveChange, showLinkPanel]);

  const linkedAtLabel =
    isGoogleConnected && googleIdentity
      ? t("pages.workspace.settingsHub.connectedAccounts.linkedOn").replace(
          "{date}",
          formatLocaleDate(googleIdentity.linked_at, locale),
        )
      : null;

  const linkedIdentityDisplay =
    googleIdentity?.provider_email && linkedAtLabel
      ? `${googleIdentity.provider_email} · ${linkedAtLabel}`
      : (googleIdentity?.provider_email ?? linkedAtLabel);

  const statusText =
    linkedIdentityDisplay ??
    t("pages.workspace.settingsHub.connectedAccounts.notLinkedHint");

  return (
    <section
      className="space-y-4"
      aria-labelledby="settings-oauth-heading"
      data-component="AccountOAuthSection"
    >
      {showLinkPanel ? (
        <GoogleAccountLinkPanel
          locale={locale}
          accountEmail={profile.email}
          isGoogleConnected={isGoogleConnected}
          linkedAtLabel={linkedIdentityDisplay}
          resultState={resultVariant}
          resultDescriptionOverride={
            activeResult === OAUTH_LINK_QUERY_RESULTS.sessionExpired
              ? t(
                  "pages.workspace.settingsHub.connectedAccounts.sessionExpiredToast",
                )
              : null
          }
          isConnecting={isConnecting}
          onContinueWithGoogle={() => void handleConnectGoogle()}
          onCancelPending={() => setIsConnecting(false)}
          onTryAgain={() => {
            setIsDismissed(true);
            setCapturedResult(null);
            onDismissResult?.();
            setIsLinkPanelOpen(true);
          }}
          onBackToAccount={handleDismissResult}
        />
      ) : (
        <div className="space-y-4 rounded-xl border border-border bg-card p-4 @md:p-5">
          {/* Keep provider state and its action inside the linked-accounts section. */}
          <SettingsSectionHeading
            id="settings-oauth-heading"
            icon={<Link2Icon />}
            title={t("pages.workspace.settingsHub.connectedAccounts.title")}
          />

          {isError ? (
            <Alert variant="destructive" data-testid="oauth-load-error-alert">
              <AlertCircleIcon className="size-4" aria-hidden="true" />
              <AlertTitle>
                {t(
                  "pages.workspace.settingsHub.connectedAccounts.loadFailedTitle",
                )}
              </AlertTitle>
              <AlertDescription className="mt-2 flex flex-wrap items-center gap-2">
                <span>
                  {t(
                    "pages.workspace.settingsHub.connectedAccounts.loadFailedDetail",
                  )}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void refetch()}
                >
                  {t("pages.workspace.settingsHub.connectedAccounts.retry")}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          <LinkedIdentityRow
            providerLabel={t(
              "pages.workspace.settingsHub.connectedAccounts.google",
            )}
            statusText={statusText}
            actionLabel={t(
              "pages.workspace.settingsHub.connectedAccounts.linkGoogleAccount",
            )}
            linkedBadgeLabel={t(
              "pages.workspace.settingsHub.connectedAccounts.connected",
            )}
            isLinked={isGoogleConnected}
            isLoading={isPending}
            onAction={() => {
              setIsDismissed(false);
              setIsLinkPanelOpen(true);
            }}
          />
        </div>
      )}
    </section>
  );
}
