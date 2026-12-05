import { describe, expect, it, jest } from "@jest/globals";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.ts";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.ts";
import type { AuthAuditService } from "../../application/services/auth/auth-audit.service.ts";
import { User } from "../../domain/models/auth.models.ts";
import { PrismaSignUpPersistence } from "./prisma-sign-up.persistence.ts";

function makeFixture(emailVerified = false) {
  const user = new User({
    email: "test-signup-verification@example.test",
    passwordHash: "test-only-password-hash",
    emailVerified,
  });
  const transaction = jest.fn();
  const repository = new PrismaSignUpPersistence(
    { $transaction: transaction } as unknown as PrismaService,
    {} as AuthAuditService,
    {} as AuditWriterService,
  );
  return { user, repository, transaction };
}

describe("PrismaSignUpPersistence unverified sign-up invariant", () => {
  it("rejects creating a pre-verified self sign-up user before starting any transaction", async () => {
    const { user, repository, transaction } = makeFixture(true);

    await expect(
      repository.createPendingVerificationAndAudit({
        user,
        verificationRecordId: "verif-1",
        verificationTokenHash: "test-only-token-hash",
        tokenFingerprint: "test-only-fingerprint",
        verificationExpiresAt: Date.now() + 60_000,
        correlationId: "test-signup-preverified-rejection",
      }),
    ).rejects.toThrow("Self sign-up user must start with emailVerified=false");
    expect(transaction).not.toHaveBeenCalled();
  });
});
