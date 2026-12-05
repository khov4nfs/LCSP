import type { ResendEmailVerificationInput } from "@lcsp/contracts/auth";
import type { RequestMeta } from "../../contracts/auth/common.contract.ts";

/**
 * Carries target email and origin metadata to issue a fresh verification link for an unverified account.
 */
export class ResendEmailVerificationCommand {
  constructor(
    public readonly payload: ResendEmailVerificationInput,
    public readonly requestMeta: RequestMeta = {},
  ) {}
}
