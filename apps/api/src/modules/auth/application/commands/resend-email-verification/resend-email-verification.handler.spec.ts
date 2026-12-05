import { describe, expect, it, jest } from "@jest/globals";
import { USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";

import { User } from "../../../domain/entities/user.entity.ts";
import { ResendEmailVerificationCommand } from "./resend-email-verification.command.ts";
import { ResendEmailVerificationHandler } from "./resend-email-verification.handler.ts";

describe("ResendEmailVerificationHandler", () => {
  const correlationId = "resend-verif-corr-1";
  const now = 1_700_000_000_000;

  const createSupport = () => ({
    createCorrelationId: jest.fn(() => correlationId),
    now: jest.fn(() => now),
  });

  it("issues a rotated verification token and sends mail for unverified active users", async () => {
    const user = new User({
      email: "unverified@example.test",
      displayName: "Pending User",
      passwordHash: "hash",
      emailVerified: false,
      accessStatus: USER_ACCESS_STATUSES.active,
    });
    const authAudit = { write: jest.fn(() => Promise.resolve()) };
    const users = {
      findByEmail: jest.fn(() => Promise.resolve(user)),
    };
    const verifications = {
      findVerificationRecordByFingerprint: jest.fn(),
      issueVerificationToken: jest.fn(() => Promise.resolve()),
      confirmEmailVerification: jest.fn(),
    };
    const notifier = { notify: jest.fn(() => Promise.resolve()) };

    const handler = new ResendEmailVerificationHandler(
      createSupport() as never,
      authAudit as never,
      users as never,
      verifications as never,
      notifier,
    );

    const result = await handler.execute(
      new ResendEmailVerificationCommand(
        { email: "  UNVERIFIED@Example.Test " },
        { correlationId, app_origin: "https://lcsp.example" },
      ),
    );

    expect(result).toEqual({ ok: true, correlationId });
    expect(verifications.issueVerificationToken).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: user.id,
        correlationId,
        now,
      }),
    );
    expect(notifier.notify).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: user.id,
        email: "unverified@example.test",
        token: expect.any(String),
        appOrigin: "https://lcsp.example",
      }),
    );
  });

  it("returns generic success without sending mail when account is already verified or absent", async () => {
    const verifiedUser = new User({
      email: "verified@example.test",
      displayName: "Verified User",
      passwordHash: "hash",
      emailVerified: true,
      accessStatus: USER_ACCESS_STATUSES.active,
    });
    const authAudit = { write: jest.fn(() => Promise.resolve()) };
    const users = {
      findByEmail: jest.fn(() => Promise.resolve(verifiedUser)),
    };
    const verifications = {
      findVerificationRecordByFingerprint: jest.fn(),
      issueVerificationToken: jest.fn(),
      confirmEmailVerification: jest.fn(),
    };
    const notifier = { notify: jest.fn() };

    const handler = new ResendEmailVerificationHandler(
      createSupport() as never,
      authAudit as never,
      users as never,
      verifications as never,
      notifier as never,
    );

    const result = await handler.execute(
      new ResendEmailVerificationCommand(
        { email: "verified@example.test" },
        { correlationId },
      ),
    );

    expect(result).toEqual({ ok: true, correlationId });
    expect(verifications.issueVerificationToken).not.toHaveBeenCalled();
    expect(notifier.notify).not.toHaveBeenCalled();
  });
});
