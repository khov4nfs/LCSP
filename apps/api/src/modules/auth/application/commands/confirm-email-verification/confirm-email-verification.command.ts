import type { ConfirmEmailVerificationInput } from "@lcsp/contracts/auth";
import type { RequestMeta } from "../../contracts/auth/common.contract.ts";

/**
 * Carries an opaque verification token and correlation metadata into email confirmation.
 */
export class ConfirmEmailVerificationCommand {
  constructor(
    public readonly payload: ConfirmEmailVerificationInput,
    public readonly requestMeta: RequestMeta = {},
  ) {}
}
