export type ResendEmailVerificationSuccess = {
  ok: true;
  correlationId: string;
};

export type ConfirmEmailVerificationSuccess = {
  ok: true;
  verified: true;
  correlationId: string;
};
