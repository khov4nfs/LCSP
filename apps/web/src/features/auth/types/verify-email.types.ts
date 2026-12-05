import type { MessageKey } from "@lcsp/i18n";

export type VerifyEmailPageProps = {
  token?: string;
  initialEmail?: string;
  sent?: boolean;
};

export const VERIFY_EMAIL_STATES = {
  idle: "IDLE",
  verifying: "VERIFYING",
  verified: "VERIFIED",
  invalidToken: "INVALID_TOKEN",
  error: "ERROR",
} as const;

export type VerifyEmailState =
  (typeof VERIFY_EMAIL_STATES)[keyof typeof VERIFY_EMAIL_STATES];

export type VerifyEmailFeedback = {
  titleKey: MessageKey;
  detailKey: MessageKey;
};
