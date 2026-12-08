import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { CommandBus } from "@nestjs/cqrs";

import {
  confirmEmailVerificationSchema,
  resendEmailVerificationSchema,
  revokeSessionSchema,
  signInSchema,
  signUpSchema,
  type ConfirmEmailVerificationInput,
  type ResendEmailVerificationInput,
  type RevokeSessionInput,
  type SignInInput,
  type SignUpInput,
} from "@lcsp/contracts/auth";

import { ZodValidationPipe } from "../../../../platform/http/pipes/zod-validation.pipe.ts";
import {
  ConfirmEmailVerificationCommand,
  ResendEmailVerificationCommand,
  RevokeSessionCommand,
  SignInCommand,
  SignUpCommand,
} from "../../application/commands/index.ts";
import type {
  ConfirmEmailVerificationSuccess,
  ResendEmailVerificationSuccess,
  RevokeSessionSuccess,
  SignInSuccess,
  SignUpResponse,
} from "../../application/contracts/auth/index.ts";

/**
 * Controller exposing core authentication endpoints: sign-in, self-service sign-up, and session revocation.
 */
@Controller("auth")
export class AuthController {
  constructor(private readonly commandBus: CommandBus) {}

  /**
   * Public sign-in endpoint.
   * Validates credentials against `signInSchema` and returns safe user/session projection.
   */
  @Post("sign-in")
  @HttpCode(HttpStatus.OK)
  async signIn(
    @Body(new ZodValidationPipe(signInSchema)) payload: SignInInput,
    @Headers("x-correlation-id") correlationId?: string,
  ): Promise<SignInSuccess> {
    return this.commandBus.execute<SignInCommand, SignInSuccess>(
      new SignInCommand(payload, { correlationId }),
    );
  }

  /**
   * Public self-service sign-up endpoint.
   * Validates payload against `signUpSchema`, creates an unverified user, and dispatches verification email.
   */
  @Post("sign-up")
  async signUp(
    @Body(new ZodValidationPipe(signUpSchema)) payload: SignUpInput,
    @Headers("x-correlation-id") correlationId?: string,
    @Headers("x-app-origin") appOrigin?: string,
  ): Promise<SignUpResponse> {
    return this.commandBus.execute<SignUpCommand, SignUpResponse>(
      new SignUpCommand({
        email: payload.email,
        displayName: payload.display_name,
        password: payload.password,
        correlationId,
        appOrigin,
      }),
    );
  }

  /**
   * Public email verification confirmation endpoint.
   * Validates the opaque verification token and marks the account email verified.
   */
  @Post("verify-email/confirm")
  @HttpCode(HttpStatus.OK)
  async confirmEmailVerification(
    @Body(new ZodValidationPipe(confirmEmailVerificationSchema))
    payload: ConfirmEmailVerificationInput,
    @Headers("x-correlation-id") correlationId?: string,
  ): Promise<ConfirmEmailVerificationSuccess> {
    return this.commandBus.execute<
      ConfirmEmailVerificationCommand,
      ConfirmEmailVerificationSuccess
    >(new ConfirmEmailVerificationCommand(payload, { correlationId }));
  }

  /**
   * Public verification email resend endpoint.
   * Dispatches a fresh single-use verification link when an unverified active account matches.
   */
  @Post("verify-email/resend")
  @HttpCode(HttpStatus.OK)
  async resendEmailVerification(
    @Body(new ZodValidationPipe(resendEmailVerificationSchema))
    payload: ResendEmailVerificationInput,
    @Headers("x-correlation-id") correlationId?: string,
    @Headers("x-app-origin") appOrigin?: string,
  ): Promise<ResendEmailVerificationSuccess> {
    return this.commandBus.execute<
      ResendEmailVerificationCommand,
      ResendEmailVerificationSuccess
    >(
      new ResendEmailVerificationCommand(payload, {
        correlationId,
        app_origin: appOrigin,
      }),
    );
  }

  /**
   * Public session revocation endpoint.
   * Revokes the specified session token.
   */
  @Post("revoke-session")
  async revokeSession(
    @Body(new ZodValidationPipe(revokeSessionSchema)) body: RevokeSessionInput,
    @Headers("x-correlation-id") correlationId?: string,
  ): Promise<RevokeSessionSuccess> {
    return this.commandBus.execute<RevokeSessionCommand, RevokeSessionSuccess>(
      new RevokeSessionCommand(body.session_token, { correlationId }),
    );
  }
}
