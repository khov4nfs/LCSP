"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { resolveMessage } from "@lcsp/i18n";
import { useEffect, useRef, useState } from "react";
import { FormProvider, useForm, useFormContext } from "react-hook-form";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { FieldGroup } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { useAppLocale } from "@/components/providers/locale-provider";
import {
  useConfirmEmailVerificationMutation,
  useResendEmailVerificationMutation,
} from "@/lib/api/auth-queries";
import {
  API_OUTCOME_KINDS,
  API_REDIRECT_LOCATIONS,
} from "@/lib/api/outcome-kinds";

import {
  resendVerifyEmailSchema,
  type ResendVerifyEmailFormValues,
} from "../../schemas/verify-email.schema";
import {
  VERIFY_EMAIL_STATES,
  type VerifyEmailFeedback,
  type VerifyEmailPageProps,
  type VerifyEmailState,
} from "../../types/verify-email.types";
import {
  AuthFormSurface,
  AuthHeading,
  AuthInlineLink,
  AuthNote,
  AuthPrimaryButton,
  AuthTextField,
} from "../molecules/auth-form-primitives";

/**
 * Handles both email-link verification confirmation (`?token=...`) and resend verification requests (`?sent=1&email=...`).
 */
export function VerifyEmailForm({
  token = "",
  initialEmail = "",
  sent = false,
}: VerifyEmailPageProps) {
  const locale = useAppLocale();
  const confirmMutation = useConfirmEmailVerificationMutation();
  const resendMutation = useResendEmailVerificationMutation();
  const { mutateAsync: confirmVerification } = confirmMutation;
  const trimmedToken = token.trim();
  const attemptedTokenRef = useRef<string | null>(null);

  const [verificationState, setVerificationState] = useState<VerifyEmailState>(
    trimmedToken ? VERIFY_EMAIL_STATES.verifying : VERIFY_EMAIL_STATES.idle,
  );
  const [confirmError, setConfirmError] = useState<VerifyEmailFeedback | null>(
    null,
  );
  const [resendFeedback, setResendFeedback] = useState<
    | { ok: true }
    | { ok: false; feedback: VerifyEmailFeedback }
    | null
  >(null);

  const form = useForm<ResendVerifyEmailFormValues>({
    resolver: zodResolver(resendVerifyEmailSchema),
    defaultValues: {
      email: initialEmail,
    },
  });

  useEffect(() => {
    if (!trimmedToken || attemptedTokenRef.current === trimmedToken) {
      return;
    }
    attemptedTokenRef.current = trimmedToken;
    setVerificationState(VERIFY_EMAIL_STATES.verifying);
    setConfirmError(null);

    void confirmVerification({ token: trimmedToken })
      .then((outcome) => {
        if (outcome.kind === API_OUTCOME_KINDS.verified) {
          setVerificationState(VERIFY_EMAIL_STATES.verified);
          return;
        }
        if (outcome.kind === API_OUTCOME_KINDS.invalid) {
          setVerificationState(VERIFY_EMAIL_STATES.invalidToken);
          setConfirmError({
            titleKey: "auth.errors.emailVerificationInvalid.title",
            detailKey: "auth.errors.emailVerificationInvalid.detail",
          });
          return;
        }
        setVerificationState(VERIFY_EMAIL_STATES.error);
        setConfirmError({
          titleKey: outcome.titleKey,
          detailKey: outcome.detailKey,
        });
      })
      .catch(() => {
        setVerificationState(VERIFY_EMAIL_STATES.error);
        setConfirmError({
          titleKey: "pages.verifyEmail.errors.requestFailedTitle",
          detailKey: "pages.verifyEmail.errors.requestFailedDetail",
        });
      });
  }, [confirmVerification, trimmedToken]);

  async function onResendSubmit(values: ResendVerifyEmailFormValues) {
    setResendFeedback(null);
    const outcome = await resendMutation
      .mutateAsync({ email: values.email.trim().toLowerCase() })
      .catch(() => ({
        kind: API_OUTCOME_KINDS.error,
        titleKey: "pages.verifyEmail.errors.requestFailedTitle" as const,
        detailKey: "pages.verifyEmail.errors.requestFailedDetail" as const,
      }));

    if (outcome.kind === API_OUTCOME_KINDS.requested) {
      setResendFeedback({ ok: true });
      return;
    }

    setResendFeedback({
      ok: false,
      feedback: {
        titleKey: outcome.titleKey,
        detailKey: outcome.detailKey,
      },
    });
  }

  return (
    <AuthFormSurface className="w-full" data-testid="verify-email-surface">
      <AuthHeading
        title={resolveMessage(locale, "pages.verifyEmail.formTitle")}
        description={resolveMessage(locale, "pages.verifyEmail.formDescription")}
      />

      {verificationState === VERIFY_EMAIL_STATES.verifying ? (
        <Alert className="mt-8 rounded-md border-blue-200 bg-blue-50 px-4 py-4 text-blue-800">
          {/* Place the verifying spinner on the right of the status heading. */}
          <AlertTitle className="flex items-center gap-2 text-xs font-semibold">
            <span>{resolveMessage(locale, "pages.verifyEmail.verifyingTitle")}</span>
            <Spinner aria-hidden="true" className="shrink-0" />
          </AlertTitle>
          <AlertDescription className="text-xs leading-4 text-blue-800">
            {resolveMessage(locale, "pages.verifyEmail.verifyingDescription")}
          </AlertDescription>
        </Alert>
      ) : null}

      {verificationState === VERIFY_EMAIL_STATES.verified ? (
        <div className="mt-8 flex flex-col gap-6">
          <Alert className="rounded-md border-green-200 bg-green-50 px-4 py-4 text-green-800">
            <AlertTitle className="text-xs font-semibold">
              {resolveMessage(locale, "pages.verifyEmail.verifiedTitle")}
            </AlertTitle>
            <AlertDescription className="text-xs leading-4 text-green-800">
              {resolveMessage(locale, "pages.verifyEmail.verifiedDescription")}
            </AlertDescription>
          </Alert>
          <AuthPrimaryButton
            nativeButton={false}
            render={<a href={`${API_REDIRECT_LOCATIONS.signIn}?verified=1`} />}
          >
            {resolveMessage(locale, "pages.verifyEmail.continueToSignIn")}
          </AuthPrimaryButton>
        </div>
      ) : (
        <div className="mt-8 flex flex-col gap-6">
          {sent && !trimmedToken ? (
            <Alert className="rounded-md border-green-200 bg-green-50 px-4 py-4 text-green-800">
              <AlertTitle className="text-xs font-semibold">
                {resolveMessage(locale, "pages.verifyEmail.sentTitle")}
              </AlertTitle>
              <AlertDescription className="text-xs leading-4 text-green-800">
                {resolveMessage(locale, "pages.verifyEmail.sentDescription")}
              </AlertDescription>
            </Alert>
          ) : null}

          {confirmError ? (
            <Alert
              className="rounded-md border-transparent bg-[#FEF2F2] px-3 py-4 text-[#B91C1C]"
              variant="destructive"
            >
              <AlertTitle className="text-xs">
                {resolveMessage(locale, confirmError.titleKey)}
              </AlertTitle>
              <AlertDescription className="text-xs leading-4 text-[#B91C1C]">
                {resolveMessage(locale, confirmError.detailKey)}
              </AlertDescription>
            </Alert>
          ) : null}

          <FormProvider {...form}>
            <form
              id="resend-verify-email-form"
              onSubmit={form.handleSubmit(onResendSubmit)}
              noValidate
              className="flex flex-col"
            >
              <p className="mb-4 text-xs leading-4 text-muted-foreground">
                {resolveMessage(locale, "pages.verifyEmail.resendDescription")}
              </p>
              <FieldGroup className="gap-5">
                {resendFeedback?.ok ? (
                  <Alert className="rounded-md border-green-200 bg-green-50 px-4 py-4 text-green-800">
                    <AlertTitle className="text-xs font-semibold">
                      {resolveMessage(
                        locale,
                        "pages.verifyEmail.resentSuccessTitle",
                      )}
                    </AlertTitle>
                    <AlertDescription className="text-xs leading-4 text-green-800">
                      {resolveMessage(
                        locale,
                        "pages.verifyEmail.resentSuccessDetail",
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {resendFeedback && !resendFeedback.ok ? (
                  <Alert
                    className="rounded-md border-transparent bg-[#FEF2F2] px-3 py-4 text-[#B91C1C]"
                    variant="destructive"
                  >
                    <AlertTitle className="text-xs">
                      {resolveMessage(locale, resendFeedback.feedback.titleKey)}
                    </AlertTitle>
                    <AlertDescription className="text-xs leading-4 text-[#B91C1C]">
                      {resolveMessage(locale, resendFeedback.feedback.detailKey)}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <ResendEmailField />
              </FieldGroup>
              <AuthPrimaryButton
                className="mt-6"
                type="submit"
                form="resend-verify-email-form"
                disabled={form.formState.isSubmitting}
                aria-busy={form.formState.isSubmitting}
              >
                {resolveMessage(
                  locale,
                  form.formState.isSubmitting
                    ? "pages.verifyEmail.resending"
                    : "pages.verifyEmail.resendSubmit",
                )}
                {/* Keep the loading spinner to the right of the active button label. */}
                {form.formState.isSubmitting ? (
                  <Spinner data-icon="inline-end" aria-hidden="true" />
                ) : null}
              </AuthPrimaryButton>
            </form>
          </FormProvider>

          <p className="text-left text-xs leading-4 text-muted-foreground">
            <AuthInlineLink href={API_REDIRECT_LOCATIONS.signIn}>
              {resolveMessage(locale, "pages.verifyEmail.backToSignIn")}
            </AuthInlineLink>
          </p>
        </div>
      )}

      <AuthNote className="sr-only">
        {resolveMessage(locale, "pages.verifyEmail.accessHelp")}
      </AuthNote>
    </AuthFormSurface>
  );
}

function ResendEmailField() {
  const locale = useAppLocale();
  const { register, formState } = useFormContext<ResendVerifyEmailFormValues>();
  const emailError = formState.errors.email?.message;

  return (
    <AuthTextField
      id="email"
      type="email"
      autoComplete="email"
      disabled={formState.isSubmitting}
      label={resolveMessage(locale, "pages.verifyEmail.emailLabel")}
      placeholder={resolveMessage(
        locale,
        "pages.verifyEmail.emailPlaceholder",
      )}
      description={resolveMessage(
        locale,
        "pages.verifyEmail.emailDescription",
      )}
      descriptionClassName="sr-only"
      error={
        emailError
          ? resolveMessage(
              locale,
              emailError as Parameters<typeof resolveMessage>[1],
            )
          : undefined
      }
      {...register("email")}
    />
  );
}
