import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";

import { AuthApplicationError } from "../../errors/auth-application.error.ts";
import {
  fingerprintToken,
  hashSecret,
} from "../../../../../platform/security/crypto.utils.js";
import { ConfirmEmailVerificationCommand } from "./confirm-email-verification.command.ts";
import { ConfirmEmailVerificationHandler } from "./confirm-email-verification.handler.ts";

describe("ConfirmEmailVerificationHandler", () => {
  const correlationId = "verify-confirm-corr-1";
  const now = 1_700_000_000_000;

  const createSupport = () => ({
    createCorrelationId: jest.fn(() => correlationId),
    now: jest.fn(() => now),
  });

  it("verifies and consumes a valid unexpired token", async () => {
    const rawToken = "opaque-email-verification-token";
    const tokenHash = await hashSecret(rawToken);
    const authAudit = { write: jest.fn(() => Promise.resolve()) };
    const verifications = {
      findVerificationRecordByFingerprint: jest.fn(() =>
        Promise.resolve({
          id: "rec-1",
          userId: "user-1",
          tokenHash,
          expiresAt: now + 60_000,
          consumedAt: null,
          revokedAt: null,
        }),
      ),
      issueVerificationToken: jest.fn(),
      confirmEmailVerification: jest.fn(() => Promise.resolve(true)),
    };

    const handler = new ConfirmEmailVerificationHandler(
      createSupport() as never,
      authAudit as never,
      verifications as never,
    );

    const result = await handler.execute(
      new ConfirmEmailVerificationCommand(
        { token: rawToken },
        { correlationId },
      ),
    );

    expect(result).toEqual({ ok: true, verified: true, correlationId });
    expect(
      verifications.findVerificationRecordByFingerprint,
    ).toHaveBeenCalledWith(fingerprintToken(rawToken));
    expect(verifications.confirmEmailVerification).toHaveBeenCalledWith({
      recordId: "rec-1",
      userId: "user-1",
      now,
      correlationId,
    });
  });

  it("rejects expired or missing verification tokens with EMAIL_VERIFICATION_INVALID", async () => {
    const authAudit = { write: jest.fn(() => Promise.resolve()) };
    const verifications = {
      findVerificationRecordByFingerprint: jest.fn(() => Promise.resolve(null)),
      issueVerificationToken: jest.fn(),
      confirmEmailVerification: jest.fn(),
    };

    const handler = new ConfirmEmailVerificationHandler(
      createSupport() as never,
      authAudit as never,
      verifications as never,
    );

    await expect(
      handler.execute(
        new ConfirmEmailVerificationCommand(
          { token: "missing-token" },
          { correlationId },
        ),
      ),
    ).rejects.toMatchObject({
      code: AUTH_ERROR_CODES.emailVerificationInvalid,
    } satisfies Partial<AuthApplicationError>);
    expect(verifications.confirmEmailVerification).not.toHaveBeenCalled();
  });
});
