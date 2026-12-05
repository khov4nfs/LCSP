import { z } from "zod";

/**
 * Form schema for requesting a fresh verification email using an RHF-bound email field.
 * Rationale (Why): Keeps Zod validation in a sibling schema module with `@lcsp/i18n` message keys.
 */
export const resendVerifyEmailSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "pages.verifyEmail.errors.emailRequired")
    .email("pages.verifyEmail.errors.emailInvalid"),
});

export type ResendVerifyEmailFormValues = z.infer<
  typeof resendVerifyEmailSchema
>;
