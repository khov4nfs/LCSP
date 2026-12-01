"use client";

import type { Locale } from "@lcsp/contracts/shared";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { Button } from "@/components/ui/button";
import {
  ASSOCIATION_RESULT_VARIANTS,
  AssociationResult,
  type AssociationResultVariant,
} from "../molecules/association-result";
import { GoogleSignInButton } from "../molecules/google-sign-in-button";

export type GoogleAccountLinkPanelProps = {
  locale: Locale;
  accountEmail: string;
  isGoogleConnected: boolean;
  linkedAtLabel: string | null;
  resultState: AssociationResultVariant | null;
  resultDescriptionOverride?: string | null;
  isConnecting: boolean;
  onContinueWithGoogle: () => void;
  onCancelPending: () => void;
  onTryAgain: () => void;
  onBackToAccount: () => void;
};

/**
 * Organism implementing Figma 118 Link Google account flow and its authoritative states
 * (Initial, Authorization pending, Linked, Conflict, Cancelled, Error).
 */
export function GoogleAccountLinkPanel({
  locale,
  accountEmail,
  isGoogleConnected,
  linkedAtLabel,
  resultState,
  resultDescriptionOverride,
  isConnecting,
  onContinueWithGoogle,
  onCancelPending,
  onTryAgain,
  onBackToAccount,
}: GoogleAccountLinkPanelProps) {
  const t = (key: MessageKey) => resolveMessage(locale, key);

  const effectiveState: AssociationResultVariant | null = isConnecting
    ? ASSOCIATION_RESULT_VARIANTS.pending
    : resultState;

  return (
    <section
      className="space-y-6"
      aria-labelledby="link-google-panel-heading"
      data-component="GoogleAccountLinkPanel"
    >
      <div className="space-y-1.5">
        <h2
          id="link-google-panel-heading"
          className="text-2xl font-semibold tracking-tight text-foreground"
        >
          {t("pages.workspace.settingsHub.connectedAccounts.linkPanelTitle")}
        </h2>
        <p className="max-w-[65ch] text-sm text-muted-foreground">
          {t("pages.workspace.settingsHub.connectedAccounts.linkPanelSubtitle")}
        </p>
      </div>

      {effectiveState === ASSOCIATION_RESULT_VARIANTS.pending ? (
        <AssociationResult
          variant={ASSOCIATION_RESULT_VARIANTS.pending}
          title={t("pages.workspace.settingsHub.connectedAccounts.pendingTitle")}
          description={t(
            "pages.workspace.settingsHub.connectedAccounts.pendingDescription",
          )}
          badgeLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.pendingBadge",
          )}
          primaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.cancelAction",
          )}
          primaryVariant="outline"
          onPrimaryAction={onCancelPending}
          testId="google-link-pending-card"
        />
      ) : effectiveState === ASSOCIATION_RESULT_VARIANTS.linked ? (
        <AssociationResult
          variant={ASSOCIATION_RESULT_VARIANTS.linked}
          title={t("pages.workspace.settingsHub.connectedAccounts.linkedTitle")}
          description={
            linkedAtLabel
              ? `${accountEmail} · ${linkedAtLabel}`
              : `${accountEmail} · ${t("pages.workspace.settingsHub.connectedAccounts.linkedConfirmedDetail")}`
          }
          badgeLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.linkedBadge",
          )}
          primaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.backToAccount",
          )}
          onPrimaryAction={onBackToAccount}
          testId="oauth-link-success-banner"
        />
      ) : effectiveState === ASSOCIATION_RESULT_VARIANTS.conflict ? (
        <AssociationResult
          variant={ASSOCIATION_RESULT_VARIANTS.conflict}
          title={t(
            "pages.workspace.settingsHub.connectedAccounts.conflictTitle",
          )}
          description={t(
            "pages.workspace.settingsHub.connectedAccounts.conflictDescription",
          )}
          badgeLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.conflictBadge",
          )}
          primaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.tryAgain",
          )}
          onPrimaryAction={onTryAgain}
          secondaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.backToAccount",
          )}
          onSecondaryAction={onBackToAccount}
          testId="google-link-conflict-card"
        />
      ) : effectiveState === ASSOCIATION_RESULT_VARIANTS.cancelled ? (
        <AssociationResult
          variant={ASSOCIATION_RESULT_VARIANTS.cancelled}
          title={t(
            "pages.workspace.settingsHub.connectedAccounts.cancelledTitle",
          )}
          description={t(
            "pages.workspace.settingsHub.connectedAccounts.cancelledDescription",
          )}
          badgeLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.cancelledBadge",
          )}
          primaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.tryAgain",
          )}
          onPrimaryAction={onTryAgain}
          secondaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.backToAccount",
          )}
          onSecondaryAction={onBackToAccount}
          testId="google-link-cancelled-card"
        />
      ) : effectiveState === ASSOCIATION_RESULT_VARIANTS.error ? (
        <AssociationResult
          variant={ASSOCIATION_RESULT_VARIANTS.error}
          title={t(
            "pages.workspace.settingsHub.connectedAccounts.conflictTitle",
          )}
          description={
            resultDescriptionOverride ??
            t("pages.workspace.settingsHub.connectedAccounts.errorDescription")
          }
          badgeLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.errorBadge",
          )}
          primaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.tryAgain",
          )}
          onPrimaryAction={onTryAgain}
          secondaryActionLabel={t(
            "pages.workspace.settingsHub.connectedAccounts.backToAccount",
          )}
          onSecondaryAction={onBackToAccount}
          testId="oauth-link-failure-alert"
        />
      ) : (
        <>
          <div className="space-y-1.5 rounded-xl bg-muted/45 px-5 py-4">
            <p className="text-sm font-medium text-muted-foreground">
              {t(
                "pages.workspace.settingsHub.connectedAccounts.currentAccountLabel",
              )}
            </p>
            <p className="text-xl font-semibold tracking-tight text-foreground">
              {accountEmail}
            </p>
            <p className="text-sm text-muted-foreground">
              {isGoogleConnected
                ? linkedAtLabel
                  ? `${t("pages.workspace.settingsHub.connectedAccounts.googleStatusLinked")} · ${linkedAtLabel}`
                  : t(
                      "pages.workspace.settingsHub.connectedAccounts.googleStatusLinked",
                    )
                : t(
                    "pages.workspace.settingsHub.connectedAccounts.googleStatusNotLinked",
                  )}
            </p>
          </div>

          <div className="space-y-4 rounded-xl border border-border/80 bg-card p-6">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold tracking-tight text-foreground">
                {t(
                  "pages.workspace.settingsHub.connectedAccounts.googleCardTitle",
                )}
              </h3>
              <p className="max-w-[65ch] text-sm text-foreground">
                {t(
                  "pages.workspace.settingsHub.connectedAccounts.googleCardDescription",
                )}
              </p>
              <p className="max-w-[65ch] text-sm text-muted-foreground">
                {t(
                  "pages.workspace.settingsHub.connectedAccounts.googleCardConflictNote",
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <GoogleSignInButton
                label={t(
                  "pages.workspace.settingsHub.connectedAccounts.continueWithGoogle",
                )}
                disabled={isConnecting || isGoogleConnected}
                onClick={onContinueWithGoogle}
              />
              <Button
                type="button"
                variant="outline"
                onClick={onBackToAccount}
                className="h-10 px-4 text-sm font-medium transition-[background-color,border-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              >
                {t(
                  "pages.workspace.settingsHub.connectedAccounts.backToAccount",
                )}
              </Button>
            </div>
          </div>

          <p className="text-sm text-muted-foreground">
            {t(
              "pages.workspace.settingsHub.connectedAccounts.existingMethodsNote",
            )}
          </p>
        </>
      )}
    </section>
  );
}
