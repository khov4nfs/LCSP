"use client";

import { Button } from "@/components/ui/button";

import {
  AssociationResult,
  type AssociationResultProps,
} from "./association-result";
import { GoogleSignInButton } from "./google-sign-in-button";

export type GoogleAccountLinkPanelProps = {
  title: string;
  subtitle: string;
  currentAccountLabel: string;
  currentEmail: string;
  googleStatusText: string;
  googleCardTitle: string;
  googleCardDescription: string;
  googleCardConflictNote: string;
  continueWithGoogleLabel: string;
  backToAccountLabel: string;
  existingMethodsNote: string;
  isConnecting: boolean;
  resultState: AssociationResultProps | null;
  onContinueWithGoogle: () => void;
  onBackToAccount: () => void;
};

/**
 * Dedicated Google account association view matching Figma 118 Link Google and its outcome states.
 */
export function GoogleAccountLinkPanel({
  title,
  subtitle,
  currentAccountLabel,
  currentEmail,
  googleStatusText,
  googleCardTitle,
  googleCardDescription,
  googleCardConflictNote,
  continueWithGoogleLabel,
  backToAccountLabel,
  existingMethodsNote,
  isConnecting,
  resultState,
  onContinueWithGoogle,
  onBackToAccount,
}: GoogleAccountLinkPanelProps) {
  return (
    <div
      className="space-y-4"
      data-component="GoogleAccountLinkPanel"
      data-testid="google-account-link-panel"
    >
      <div>
        <h2 className="text-xl font-semibold text-foreground">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
      </div>

      {resultState ? (
        <AssociationResult {...resultState} />
      ) : (
        <>
          <div className="space-y-1.5 rounded-xl border border-border bg-card p-5">
            <p className="text-xs font-medium text-muted-foreground">
              {currentAccountLabel}
            </p>
            <p className="text-lg font-semibold text-foreground">
              {currentEmail}
            </p>
            <p className="text-xs text-muted-foreground">{googleStatusText}</p>
          </div>

          <div className="space-y-4 rounded-xl border border-border bg-card p-5">
            <div className="space-y-1.5">
              <h3 className="text-base font-semibold text-foreground">
                {googleCardTitle}
              </h3>
              <p className="text-sm text-muted-foreground">
                {googleCardDescription}
              </p>
              <p className="text-sm text-muted-foreground">
                {googleCardConflictNote}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                label={continueWithGoogleLabel}
                disabled={isConnecting}
                onClick={onContinueWithGoogle}
              />
              <Button
                type="button"
                variant="outline"
                onClick={onBackToAccount}
                data-testid="back-to-account-button"
              >
                {backToAccountLabel}
              </Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground">{existingMethodsNote}</p>
        </>
      )}
    </div>
  );
}
