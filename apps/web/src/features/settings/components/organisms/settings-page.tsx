"use client";
import { AccountSettingsPanel } from "./account-settings-panel";
import { CapabilitiesSettingsPanel } from "./capabilities-settings-panel";
import { SecuritySettingsPanel } from "./security-settings-panel";

import { LOCALES, type Locale } from "@lcsp/contracts/shared";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { resolveMessage } from "@lcsp/i18n";
import { ChevronDownIcon } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";

import { ConfirmAccessDialog } from "@/components/organisms/confirm-access-dialog";
import { CONFIRM_ACCESS_METHODS } from "@/components/types/confirm-access-dialog.types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  CHAT_FONTS,
  type ChatFont,
  getAssessmentCompletionNotificationSnapshot,
  getChatFontSnapshot,
  setAssessmentCompletionNotificationPreference,
  setChatFont,
  subscribeToAssessmentCompletionNotification,
  subscribeToChatFont,
} from "@/lib/general-preferences";
import {
  useNotificationPreferencesQuery,
  useUpdateNotificationPreferencesMutation,
} from "@/lib/api/notification-queries";
import { requestDesktopNotificationPermission } from "@/features/notifications/utils/service-worker-notifications";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  appLocale,
  getAppLocaleSnapshot,
  hydrateAppLocaleFromCookie,
  setAppLocale,
  subscribeToAppLocale,
} from "@/lib/locale";
import { cn } from "@/lib/utils";
import {
  useAuthSessionsQuery,
  useAuthSettingsProfileQuery,
} from "@/lib/api/auth-queries";
import {
  reauthenticateWithPassword,
  verifyMfaOtp,
} from "@/lib/api/auth-client";
import { useProviderCredentialStatusesQuery } from "@/lib/api/github-repository-queries";
import {
  API_OUTCOME_KINDS,
  API_REDIRECT_LOCATIONS,
} from "@/lib/api/outcome-kinds";
import { BillingSettingsPanel } from "@/features/billing/components/organisms/billing-settings-panel";
import { CustomerUsageSettingsPanel } from "@/features/billing/components/organisms/customer-usage-settings-panel";
import type { MfaVerifyFormValues } from "@/features/auth/schemas/mfa-verify.schema";

import { RepositoriesSettingsSection } from "./repositories-settings-section";
import { ProfileSettingsSection } from "./profile-settings-section";
import { PrivacySettingsPanel } from "./privacy-settings-panel";
import { SettingsSidebar } from "./settings-sidebar";
import { SETTINGS_SECTION_IDS } from "../../types/settings.types";
import type { SettingsSectionId } from "../../types/settings.types";
import type {
  SettingsAlertMessage,
  SettingsPageProps,
  SettingsSensitiveAction,
} from "../../types/settings-page.types";
import type { ProfileSettingsSectionProps } from "../../types/profile-settings.types";
import {
  SETTINGS_PRESENTATIONS,
  SETTINGS_SENSITIVE_ACTIONS,
} from "../../config/settings-page.config";
import { normalizeSettingsSection } from "../../utils/settings-page.utils";

export function SettingsPage({
  activeSection: controlledActiveSection,
  onSectionChange,
  presentation = SETTINGS_PRESENTATIONS.page,
}: SettingsPageProps = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const settingsLocale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );

  useEffect(() => {
    hydrateAppLocaleFromCookie();
  }, []);
  const legacyHashSection = useSyncExternalStore(
    subscribeToHashChange,
    getCurrentHashSection,
    getServerHashSection,
  );
  const requestedSection = searchParams.get("section");
  const activeSection =
    controlledActiveSection ??
    normalizeSettingsSection(requestedSection ?? legacyHashSection);

  const profileQuery = useAuthSettingsProfileQuery();
  const sessionsQuery = useAuthSessionsQuery();
  const providerCredentialStatusesQuery = useProviderCredentialStatusesQuery();
  const oauthLinkParam = searchParams.get("oauth_link");

  const [confirmAccessOpen, setConfirmAccessOpen] = useState(false);
  // Keep a stable parent focus target because the confirmation button may unmount when step-up opens.
  const settingsPageRef = useRef<HTMLElement | null>(null);
  const [pendingSensitiveAction, setPendingSensitiveAction] =
    useState<SettingsSensitiveAction | null>(null);
  // Observe dismissal synchronously when an already-submitted proof resolves later.
  const activeSensitiveAction = useRef<SettingsSensitiveAction | null>(null);
  const [confirmAccessMfaError, setConfirmAccessMfaError] =
    useState<SettingsAlertMessage | null>(null);
  const [confirmAccessPasswordError, setConfirmAccessPasswordError] =
    useState<SettingsAlertMessage | null>(null);

  const profile = profileQuery.data;

  function openSensitiveAction(action: SettingsSensitiveAction) {
    activeSensitiveAction.current?.resolveResult?.(false);
    activeSensitiveAction.current = action;
    setConfirmAccessMfaError(null);
    setConfirmAccessPasswordError(null);
    setPendingSensitiveAction(action);
    setConfirmAccessOpen(true);
  }

  function closeConfirmAccessDialog(cancelled = true) {
    const action = activeSensitiveAction.current;
    activeSensitiveAction.current = null;
    if (cancelled) {
      action?.resolveResult?.(false);
    }
    setConfirmAccessOpen(false);
    setPendingSensitiveAction(null);
    setConfirmAccessMfaError(null);
    setConfirmAccessPasswordError(null);
  }

  /**
   * Business purpose: Resume the pending Settings action after access has been confirmed.
   * Business rules:
   * - Settings challenges release the waiting caller, which owns the pending profile or session mutation.
   * - Provider credentials retain their existing authenticated retry path.
   * Execution flow:
   * 1. Match the pending action and execute it or release its waiting caller.
   * Failure cases:
   * - Unrecognized actions fail closed without authorizing the waiting caller.
   * Side effects:
   * - May retry credential work or release a Settings reauthentication challenge.
   */
  function executeSensitiveAction(action: SettingsSensitiveAction): boolean {
    switch (action.kind) {
      case SETTINGS_SENSITIVE_ACTIONS.reauthenticateSettings:
        return true;
      case SETTINGS_SENSITIVE_ACTIONS.reauthenticateProviderCredential:
        action.retry();
        return true;
      default:
        return false;
    }
  }

  /**
   * Business purpose: Verify the password for the active Settings action.
   * Business rules: A dismissed or replaced challenge cannot authorize a write.
   * Execution flow:
   * 1. Verify the password, check that the challenge is still current, and resume the action.
   * Failure cases: Invalid proof or expired access stays in the current challenge.
   * Side effects: May resume a protected Settings operation.
   */
  async function handleConfirmAccessPasswordSubmit(values: {
    password: string;
  }) {
    const action = activeSensitiveAction.current;
    if (!action) {
      return;
    }

    setConfirmAccessPasswordError(null);
    // Submit proof directly so neither passwords nor OTPs become query-cache variables.
    const outcome = await reauthenticateWithPassword(values).catch(() => ({
      kind: API_OUTCOME_KINDS.error,
      titleKey: "pages.signIn.errors.requestFailedTitle" as const,
      detailKey: "pages.signIn.errors.requestFailedDetail" as const,
    }));

    // A verification response belongs only to the challenge that submitted it.
    if (activeSensitiveAction.current !== action) return;
    if (outcome.kind === API_OUTCOME_KINDS.invalid) {
      setConfirmAccessPasswordError({
        titleKey: "auth.errors.invalidCredentials.title",
        detailKey: "auth.errors.invalidCredentials.detail",
      });
      return;
    }

    if (outcome.kind === API_OUTCOME_KINDS.sessionInvalid) {
      setConfirmAccessPasswordError({
        titleKey: "auth.errors.sessionInvalid.title",
        detailKey: "auth.errors.sessionInvalid.detail",
      });
      return;
    }

    if (outcome.kind === API_OUTCOME_KINDS.error) {
      setConfirmAccessPasswordError({
        titleKey: outcome.titleKey,
        detailKey: outcome.detailKey,
      });
      return;
    }

    const success = executeSensitiveAction(action);
    action.resolveResult?.(success);
    closeConfirmAccessDialog(false);
  }

  /**
   * Business purpose: Verify an authenticator code for the active Settings action.
   * Business rules: The same challenge must still be active after verification and refresh.
   * Execution flow:
   * 1. Verify the code and refresh account access before unlocking the action.
   * Failure cases: Dismissed or unsuccessful challenges cannot resume a write.
   * Side effects: Refreshes account queries and may resume a protected Settings operation.
   */
  async function handleConfirmAccessOtpSubmit(values: MfaVerifyFormValues) {
    const action = activeSensitiveAction.current;
    if (!action) return;
    setConfirmAccessMfaError(null);
    const outcome = await verifyMfaOtp(values).catch(() => ({
      kind: API_OUTCOME_KINDS.error,
      titleKey: "pages.mfaVerify.errors.requestFailedTitle" as const,
      detailKey: "pages.mfaVerify.errors.requestFailedDetail" as const,
    }));

    if (activeSensitiveAction.current !== action) return;
    if (outcome.kind === API_OUTCOME_KINDS.verified) {
      await Promise.all([profileQuery.refetch(), sessionsQuery.refetch()]);
      if (activeSensitiveAction.current !== action) return;

      const success = executeSensitiveAction(action);
      action.resolveResult?.(success);
      closeConfirmAccessDialog(false);
      return;
    }

    setConfirmAccessMfaError(
      outcome.kind === API_OUTCOME_KINDS.sessionInvalid
        ? {
            titleKey: "auth.errors.sessionInvalid.title",
            detailKey: "auth.errors.sessionInvalid.detail",
          }
        : outcome.kind === API_OUTCOME_KINDS.mfaRequired
          ? {
              titleKey: "auth.errors.mfaRequired.title",
              detailKey: "auth.errors.mfaRequired.detail",
            }
          : {
              titleKey: outcome.titleKey,
              detailKey: outcome.detailKey,
            },
    );
  }

  /**
   * Business purpose: Obtain explicit access confirmation before a sensitive Settings mutation.
   * Business rules:
   * - Reuse password/MFA verification; cancellation resolves false and cannot authorize a mutation.
   * Execution flow:
   * 1. Open the shared access dialog and wait for its confirmed or canceled outcome.
   * Failure cases:
   * - Failed verification keeps the dialog open; dismissal releases the caller without authorization.
   * Side effects:
   * - Opens the access dialog and stores the pending completion callback in Settings state.
   */
  function requestSettingsReauthentication(
    mfaRequired: boolean,
  ): Promise<boolean> {
    return new Promise((resolveResult) =>
      openSensitiveAction({
        kind: SETTINGS_SENSITIVE_ACTIONS.reauthenticateSettings,
        mfaRequired,
        resolveResult,
      }),
    );
  }

  function handleSectionChange(section: SettingsSectionId) {
    onSectionChange?.(section);
    if (!onSectionChange) {
      router.replace(`/workspace/settings?section=${section}`);
    }
  }

  /**
   * Return keyboard focus to the selected Settings tab when an API challenge replaces an unmounted confirmation dialog.
   */
  function getConfirmAccessFocusReturnTarget() {
    return settingsPageRef.current?.querySelector<HTMLElement>(
      '[data-component="SettingsTab"][aria-current="page"]',
    ) ?? false;
  }

  return (
    <main
      ref={settingsPageRef}
      className={
        presentation === SETTINGS_PRESENTATIONS.modal
          ? "flex h-full min-h-0 flex-col overflow-hidden text-foreground md:flex-row"
          : "flex flex-1 flex-col px-4 py-6 text-foreground lg:px-6"
      }
      data-component="SettingsPage"
      data-presentation={presentation}
      data-locale={settingsLocale}
    >
      <div
        className={
          presentation === SETTINGS_PRESENTATIONS.modal
            ? "flex min-h-0 flex-1 flex-col md:flex-row"
            : "mx-auto flex w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm md:min-h-205 md:flex-row"
        }
      >
        <SettingsSidebar
          activeSection={activeSection}
          onSectionChange={handleSectionChange}
        />
        <section className="min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className="h-full min-h-0">
            {/* Frame 39 is 480px wide at the base text size; keep this canonical max-width local to Settings. */}
            {profile ? (
              <ConfirmAccessDialog
                initialMethod={
                  pendingSensitiveAction?.kind ===
                    SETTINGS_SENSITIVE_ACTIONS.reauthenticateSettings &&
                  pendingSensitiveAction.mfaRequired
                    ? CONFIRM_ACCESS_METHODS.otp
                    : CONFIRM_ACCESS_METHODS.password
                }
                open={confirmAccessOpen}
                finalFocus={getConfirmAccessFocusReturnTarget}
                onOpenChange={(open) => {
                  if (open) {
                    setConfirmAccessOpen(true);
                    return;
                  }
                  closeConfirmAccessDialog(true);
                }}
                onPasswordSubmit={handleConfirmAccessPasswordSubmit}
                accountLabelKey="pages.workspace.settingsHub.reauth.accountLabel"
                accountHandle={profile.email}
                avatarFallback={profile.email.slice(0, 1).toUpperCase()}
                titleKey="pages.workspace.settingsHub.reauth.title"
                descriptionKey="pages.workspace.settingsHub.reauth.description"
                passwordLabelKey="pages.signIn.passwordLabel"
                passwordPlaceholderKey="pages.workspace.settingsHub.reauth.passwordPlaceholder"
                forgotPasswordHref={API_REDIRECT_LOCATIONS.recoveryRequest}
                forgotPasswordLabelKey="pages.signIn.forgotPassword"
                supportTitleKey="pages.workspace.settingsHub.reauth.supportTitle"
                confirmLabelKey="pages.workspace.settingsHub.reauth.confirm"
                confirmingLabelKey="pages.workspace.settingsHub.reauth.confirming"
                closeLabelKey="pages.workspace.settingsHub.reauth.close"
                // Bound this Settings dialog so enlarged text keeps its header and actions reachable.
                constrainToViewport
                className="max-w-120"
                // Stack the Settings confirmation heading on narrow screens so translated text does not consume the scroll viewport.
                headerClassName="max-sm:flex-col max-sm:gap-1 max-sm:px-2 max-sm:py-2 max-sm:pr-11"
                iconClassName="max-sm:size-6"
                titleClassName="max-sm:text-lg"
                errorTitleKey={confirmAccessPasswordError?.titleKey}
                errorKey={confirmAccessPasswordError?.detailKey ?? null}
                mfa={{
                  isEnabled: profile.mfa_enrolled,
                  isConfigured: profile.mfa_enrolled,
                  onSubmit: handleConfirmAccessOtpSubmit,
                  otpLabelKey: "pages.mfaVerify.otpLabel",
                  otpDescriptionKey: "pages.mfaVerify.otpDescription",
                  otpPlaceholderKey:
                    "pages.workspace.settingsHub.reauth.otpPlaceholder",
                  verifyLabelKey: "pages.workspace.settingsHub.reauth.verify",
                  verifyingLabelKey:
                    "pages.workspace.settingsHub.reauth.verifying",
                  switchToMfaLabelKey: profile.mfa_enrolled
                    ? "pages.workspace.settingsHub.reauth.useAuthenticator"
                    : "pages.workspace.settingsHub.reauth.setUpMfa",
                  switchToPasswordLabelKey:
                    "pages.workspace.settingsHub.reauth.usePassword",
                  onSetupRequest: () => {
                    router.push(API_REDIRECT_LOCATIONS.mfaEnroll);
                  },
                  errorTitleKey: confirmAccessMfaError?.titleKey,
                  errorKey: confirmAccessMfaError?.detailKey ?? null,
                }}
              />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.general ? (
              <GeneralSettingsPanel
                onReauthenticate={requestSettingsReauthentication}
              />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.account ? (
              <AccountSettingsPanel
                locale={settingsLocale}
                onReauthenticate={requestSettingsReauthentication}
                oauthLinkResult={oauthLinkParam}
              />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.security ? (
              <SecuritySettingsPanel
                locale={settingsLocale}
                onReauthenticate={requestSettingsReauthentication}
              />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.privacy ? (
              <PrivacySettingsPanel locale={settingsLocale} />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.billing ? (
              <BillingSettingsPanel locale={settingsLocale} />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.usage ? (
              <CustomerUsageSettingsPanel
                locale={settingsLocale}
                onOpenBilling={() =>
                  handleSectionChange(SETTINGS_SECTION_IDS.billing)
                }
              />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.capabilities ? (
              <CapabilitiesSettingsPanel locale={settingsLocale} />
            ) : null}

            {activeSection === SETTINGS_SECTION_IDS.connectors ? (
              <RepositoriesSettingsSection
                providerCredentialStatuses={
                  providerCredentialStatusesQuery.data ?? []
                }
                isLoading={providerCredentialStatusesQuery.isPending}
                loadFailed={providerCredentialStatusesQuery.isError}
                onRetry={() => void providerCredentialStatusesQuery.refetch()}
                onReauthenticate={(retry, onCancel) =>
                  openSensitiveAction({
                    kind: SETTINGS_SENSITIVE_ACTIONS.reauthenticateProviderCredential,
                    retry,
                    resolveResult: (confirmed) => {
                      if (!confirmed) onCancel?.();
                    },
                  })
                }
              />
            ) : null}
          </div>
        </section>
      </div>
    </main>
  );
}

function subscribeToHashChange(onStoreChange: () => void) {
  window.addEventListener("hashchange", onStoreChange);
  return () => window.removeEventListener("hashchange", onStoreChange);
}

function getCurrentHashSection() {
  return window.location.hash.replace(/^#/, "") || null;
}

function getServerHashSection() {
  return null;
}

function GeneralSettingsPanel({
  onReauthenticate,
}: ProfileSettingsSectionProps) {
  return (
    <section
      className="h-full min-h-0 space-y-6 overflow-y-auto px-4 py-8 md:px-8"
      data-component="GeneralSettingsPanel"
    >
      <ProfileSettingsSection onReauthenticate={onReauthenticate} />
      <Separator />
      <section
        className="space-y-5"
        aria-labelledby="settings-preferences-heading"
      >
        <h2 id="settings-preferences-heading" className="text-lg font-semibold">
          {resolveMessage(
            appLocale,
            "pages.workspace.settingsHub.general.preferencesTitle",
          )}
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="text-sm" htmlFor="settings-language">
            {resolveMessage(
              appLocale,
              "pages.workspace.settingsHub.general.language",
            )}
          </label>
          <SettingsLanguageSelect />
        </div>
        <Separator />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <label
                className="text-sm font-medium"
                htmlFor="settings-chat-font"
              >
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.chatFont",
                )}
              </label>
              <Badge variant="outline" className="text-xs">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.configurableBadge",
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                appLocale,
                "pages.workspace.settingsHub.general.chatFontDescription",
              )}
            </p>
          </div>
          <SettingsChatFontSelect />
        </div>
      </section>
      <Separator />
      <section
        className="space-y-5"
        aria-labelledby="settings-notifications-heading"
      >
        <h2
          id="settings-notifications-heading"
          className="text-lg font-semibold"
        >
          {resolveMessage(
            appLocale,
            "pages.workspace.settingsHub.general.notificationsTitle",
          )}
        </h2>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.assessmentCompletions",
                )}
              </span>
              <Badge variant="outline" className="text-xs">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.configurableBadge",
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                appLocale,
                "pages.workspace.settingsHub.general.assessmentCompletionsDescription",
              )}
            </p>
          </div>
          <SettingsNotificationToggle />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.humanInputAlerts",
                )}
              </span>
              <Badge variant="outline" className="text-xs">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.configurableBadge",
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                appLocale,
                "pages.workspace.settingsHub.general.humanInputAlertsDescription",
              )}
            </p>
          </div>
          <SettingsHumanInputNotificationToggle />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.emailNotifications",
                )}
              </span>
              <Badge variant="outline" className="text-xs">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.configurableBadge",
                )}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                appLocale,
                "pages.workspace.settingsHub.general.emailNotificationsDescription",
              )}
            </p>
          </div>
          <SettingsEmailNotificationToggle />
        </div>
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {resolveMessage(
                  appLocale,
                  "pages.workspace.settingsHub.general.desktopNotifications",
                )}
              </span>
              <SettingsDesktopPermissionBadge />
            </div>
            <p className="text-xs text-muted-foreground">
              {resolveMessage(
                appLocale,
                "pages.workspace.settingsHub.general.desktopNotificationsDescription",
              )}
            </p>
          </div>
          <SettingsDesktopNotificationToggle />
        </div>
      </section>
    </section>
  );
}

function SettingsChatFontSelect() {
  const font = useSyncExternalStore(
    subscribeToChatFont,
    getChatFontSnapshot,
    getChatFontSnapshot,
  );

  function handleFontChange(value: string) {
    if (value === CHAT_FONTS.inter || value === CHAT_FONTS.mono) {
      setChatFont(value);
      toast.success(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.chatFontSaved",
        ),
      );
    }
  }

  const fontLabels: Record<ChatFont, Parameters<typeof resolveMessage>[1]> = {
    [CHAT_FONTS.inter]: "pages.workspace.settingsHub.general.chatFontInter",
    [CHAT_FONTS.mono]: "pages.workspace.settingsHub.general.chatFontMono",
  };
  const selectedLabel = resolveMessage(appLocale, fontLabels[font]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            id="settings-chat-font"
            type="button"
            aria-label={resolveMessage(
              appLocale,
              "pages.workspace.settingsHub.general.chatFont",
            )}
            className="flex h-9 w-44 items-center justify-between rounded-lg border border-input bg-muted/35 px-3 text-left text-[13px] font-normal text-foreground outline-none transition-colors hover:bg-muted/45 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            data-component="SettingsChatFontSelectTrigger"
          >
            <span className="min-w-0 truncate">{selectedLabel}</span>
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
          </button>
        }
      />
      <DropdownMenuContent
        align="end"
        className="w-56 rounded-xl border-border bg-popover p-1.75 shadow-[0_8px_18px_rgba(0,0,0,0.35)]"
      >
        <DropdownMenuRadioGroup value={font} onValueChange={handleFontChange}>
          {Object.values(CHAT_FONTS).map((option) => {
            const selected = option === font;
            return (
              <DropdownMenuRadioItem
                key={option}
                value={option}
                className={cn(
                  "h-9.5 rounded-lg px-3 pr-9 text-sm text-foreground focus:bg-accent focus:text-accent-foreground",
                  selected && "bg-accent font-medium text-accent-foreground",
                )}
                data-chat-font-option={option}
              >
                {resolveMessage(appLocale, fontLabels[option])}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SettingsNotificationToggle() {
  const enabled = useSyncExternalStore(
    subscribeToAssessmentCompletionNotification,
    getAssessmentCompletionNotificationSnapshot,
    getAssessmentCompletionNotificationSnapshot,
  );

  function handleToggle(checked: boolean) {
    setAssessmentCompletionNotificationPreference(checked);
    toast.success(
      resolveMessage(
        appLocale,
        "pages.workspace.settingsHub.general.notificationsSaved",
      ),
    );
  }

  return (
    <Switch
      checked={enabled}
      onCheckedChange={handleToggle}
      aria-label={resolveMessage(
        appLocale,
        "pages.workspace.settingsHub.general.assessmentCompletions",
      )}
    />
  );
}

function SettingsHumanInputNotificationToggle() {
  const preferencesQuery = useNotificationPreferencesQuery();
  const updateMutation = useUpdateNotificationPreferencesMutation();
  const enabled = preferencesQuery.data?.inAppEnabled ?? true;

  /**
   * Business purpose: Persist the user's in-app HITL notification toggle to the backend.
   *
   * Business rules:
   * - Disables toggle while loading/error or saving so stale state cannot submit.
   *
   * Execution flow:
   * 1. Call `updateMutation.mutateAsync({ inAppEnabled: checked })`.
   * 2. Show localized success or error toast.
   *
   * Failure cases:
   * - Network/API failures display `notificationsSaveError` toast without mutating cache.
   *
   * Side effects:
   * - Issues `PATCH /api/notifications/preferences`.
   */
  async function handleToggle(checked: boolean) {
    try {
      await updateMutation.mutateAsync({ inAppEnabled: checked });
      toast.success(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaved",
        ),
      );
    } catch {
      toast.error(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaveError",
        ),
      );
    }
  }

  return (
    <Switch
      checked={enabled}
      disabled={preferencesQuery.isPending || updateMutation.isPending}
      onCheckedChange={(checked) => {
        void handleToggle(checked);
      }}
      aria-label={resolveMessage(
        appLocale,
        "pages.workspace.settingsHub.general.humanInputAlerts",
      )}
    />
  );
}

function SettingsEmailNotificationToggle() {
  const preferencesQuery = useNotificationPreferencesQuery();
  const updateMutation = useUpdateNotificationPreferencesMutation();
  const enabled = preferencesQuery.data?.emailEnabled ?? true;

  /**
   * Business purpose: Persist the user's HITL email notification preference to the backend.
   *
   * Business rules:
   * - Enabled by default; disabling suppresses future HITL email outbox jobs for this owner.
   *
   * Execution flow:
   * 1. Call `updateMutation.mutateAsync({ emailEnabled: checked, locale: appLocale })`.
   * 2. Show localized success or error toast.
   *
   * Failure cases:
   * - Network/API failures surface `notificationsSaveError` toast cleanly.
   *
   * Side effects:
   * - Issues `PATCH /api/notifications/preferences`.
   */
  async function handleToggle(checked: boolean) {
    try {
      await updateMutation.mutateAsync({
        emailEnabled: checked,
        locale: appLocale,
      });
      toast.success(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaved",
        ),
      );
    } catch {
      toast.error(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaveError",
        ),
      );
    }
  }

  return (
    <Switch
      checked={enabled}
      disabled={preferencesQuery.isPending || updateMutation.isPending}
      onCheckedChange={(checked) => {
        void handleToggle(checked);
      }}
      aria-label={resolveMessage(
        appLocale,
        "pages.workspace.settingsHub.general.emailNotifications",
      )}
    />
  );
}

const DESKTOP_PERMISSION_UNSUPPORTED = "unsupported" as const;

type DesktopNotificationPermissionState =
  | NotificationPermission
  | typeof DESKTOP_PERMISSION_UNSUPPORTED;

function readDesktopPermission(): DesktopNotificationPermissionState {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return DESKTOP_PERMISSION_UNSUPPORTED;
  }
  return window.Notification.permission;
}

function getServerDesktopPermission(): DesktopNotificationPermissionState {
  return "default";
}

function subscribeDesktopPermission(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("focus", onStoreChange);
  window.addEventListener(
    "lcsp:desktop-notification-permission-change",
    onStoreChange,
  );
  return () => {
    window.removeEventListener("focus", onStoreChange);
    window.removeEventListener(
      "lcsp:desktop-notification-permission-change",
      onStoreChange,
    );
  };
}

function SettingsDesktopPermissionBadge() {
  const permission = useSyncExternalStore(
    subscribeDesktopPermission,
    readDesktopPermission,
    getServerDesktopPermission,
  );

  const labelKey =
    permission === "granted"
      ? "pages.workspace.settingsHub.general.desktopPermissionGranted"
      : permission === "denied"
        ? "pages.workspace.settingsHub.general.desktopPermissionDenied"
        : permission === DESKTOP_PERMISSION_UNSUPPORTED
          ? "pages.workspace.settingsHub.general.desktopPermissionUnsupported"
          : "pages.workspace.settingsHub.general.desktopPermissionDefault";

  return (
    <Badge
      variant={permission === "granted" ? "secondary" : "outline"}
      className="text-xs"
    >
      {resolveMessage(appLocale, labelKey)}
    </Badge>
  );
}

function SettingsDesktopNotificationToggle() {
  const preferencesQuery = useNotificationPreferencesQuery();
  const updateMutation = useUpdateNotificationPreferencesMutation();
  const permission = useSyncExternalStore(
    subscribeDesktopPermission,
    readDesktopPermission,
    getServerDesktopPermission,
  );
  const enabled = preferencesQuery.data?.desktopEnabled ?? false;

  /**
   * Business purpose: Enable or disable native desktop notifications with explicit user-gesture permission handling and backend persistence.
   *
   * Business rules:
   * - Disabling persists `desktopEnabled = false` without requesting permissions.
   * - Enabling invokes `requestDesktopNotificationPermission()` directly inside the user click gesture and persists `desktopEnabled = true` only when `"granted"`.
   * - Denied or unsupported browsers display an explanatory toast and keep `desktopEnabled = false`.
   *
   * Execution flow:
   * 1. Handle disable path via `PATCH /api/notifications/preferences`.
   * 2. Request browser Notification permission when needed and register `/sw.js`.
   * 3. Persist `desktopEnabled: true` when granted and show localized feedback.
   *
   * Failure cases:
   * - Permission rejection or API failures display localized toast warnings/errors without corrupting saved preferences.
   *
   * Side effects:
   * - May trigger browser permission prompt, register Service Worker `/sw.js`, and persist `NotificationPreference`.
   */
  async function handleEnableOrToggle(checked: boolean) {
    if (!checked) {
      try {
        await updateMutation.mutateAsync({ desktopEnabled: false });
        toast.success(
          resolveMessage(
            appLocale,
            "pages.workspace.settingsHub.general.notificationsSaved",
          ),
        );
      } catch {
        toast.error(
          resolveMessage(
            appLocale,
            "pages.workspace.settingsHub.general.notificationsSaveError",
          ),
        );
      }
      return;
    }

    const nextPermission = await requestDesktopNotificationPermission();
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new Event("lcsp:desktop-notification-permission-change"),
      );
    }

    if (nextPermission === DESKTOP_PERMISSION_UNSUPPORTED) {
      toast.error(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.desktopPermissionUnsupported",
        ),
      );
      return;
    }

    if (nextPermission === "denied") {
      toast.error(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.desktopPermissionDeniedNotice",
        ),
      );
      return;
    }

    if (nextPermission !== "granted") {
      toast.warning(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.desktopPermissionNotGrantedNotice",
        ),
      );
      return;
    }

    try {
      await updateMutation.mutateAsync({ desktopEnabled: true });
      toast.success(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaved",
        ),
      );
    } catch {
      toast.error(
        resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.notificationsSaveError",
        ),
      );
    }
  }

  return (
    <div className="flex items-center gap-2">
      {permission === "default" ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={preferencesQuery.isPending || updateMutation.isPending}
          onClick={() => {
            void handleEnableOrToggle(true);
          }}
        >
          {resolveMessage(
            appLocale,
            "pages.workspace.settingsHub.general.enableDesktopButton",
          )}
        </Button>
      ) : null}
      <Switch
        checked={enabled && permission === "granted"}
        disabled={preferencesQuery.isPending || updateMutation.isPending}
        onCheckedChange={(checked) => {
          void handleEnableOrToggle(checked);
        }}
        aria-label={resolveMessage(
          appLocale,
          "pages.workspace.settingsHub.general.desktopNotifications",
        )}
      />
    </div>
  );
}

function SettingsLanguageSelect() {
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );

  function handleLocaleChange(value: string) {
    if (!LOCALES.includes(value as Locale)) return;
    setAppLocale(value as Locale);
  }

  const languageLabels: Record<Locale, Parameters<typeof resolveMessage>[1]> = {
    en: "pages.workspace.settingsHub.general.languageEnglish",
    vi: "pages.workspace.settingsHub.general.languageVietnamese",
  };
  const selectedLanguageLabel = resolveMessage(locale, languageLabels[locale]);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            id="settings-language"
            type="button"
            aria-label={resolveMessage(
              locale,
              "pages.workspace.settingsHub.general.language",
            )}
            className="flex h-9 w-36 items-center justify-between rounded-lg border border-input bg-muted/35 px-3 text-left text-[13px] font-normal text-foreground outline-none transition-colors hover:bg-muted/45 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            data-component="SettingsLanguageSelectTrigger"
          >
            <span className="min-w-0 truncate">{selectedLanguageLabel}</span>
            <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0" />
          </button>
        }
      />
      <DropdownMenuContent
        align="end"
        className="w-65 rounded-xl border-border bg-popover p-1.75 shadow-[0_8px_18px_rgba(0,0,0,0.35)]"
        data-component="SettingsLanguageSelectContent"
      >
        <DropdownMenuRadioGroup
          value={locale}
          onValueChange={handleLocaleChange}
        >
          {LOCALES.map((option) => {
            const selected = option === locale;
            return (
              <DropdownMenuRadioItem
                key={option}
                value={option}
                className={cn(
                  "h-9.5 w-61 rounded-lg px-3 pr-9 text-sm text-foreground focus:bg-accent focus:text-accent-foreground [&_[data-slot=dropdown-menu-radio-item-indicator]]:right-3 [&_[data-slot=dropdown-menu-radio-item-indicator]>svg]:size-4",
                  selected && "bg-accent font-medium text-accent-foreground",
                )}
                data-component="SettingsLanguageSelectOption"
                data-locale-option={option}
                data-selected={selected ? "true" : undefined}
              >
                {resolveMessage(locale, languageLabels[option])}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
