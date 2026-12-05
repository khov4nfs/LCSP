import { renderMailTemplate } from "../../../../platform/mail/mail-template.renderer.js";

type EmailVerificationTemplateInput = {
  verificationLink: string;
};

/**
 * Formats plain-text email verification instructions for non-HTML mail clients.
 */
export function renderEmailVerificationText({
  verificationLink,
}: EmailVerificationTemplateInput): string {
  return [
    "Thank you for creating an LCSP account.",
    "",
    `Open this link to verify your email address: ${verificationLink}`,
    "",
    "This verification link expires in 24 hours.",
    "If you did not create this account, you can ignore this email.",
  ].join("\n");
}

/**
 * Renders the HTML verification email body from the verified template directory.
 */
export function renderEmailVerificationHtml({
  verificationLink,
}: EmailVerificationTemplateInput): string {
  return renderMailTemplate("verification-email.html", {
    verificationLink,
  });
}
