-- Rationale (Why): Support hashed single-use sign-up email verification tokens inside AuthRecord.
-- Invariants (What): Additive enum update preserves existing AuthRecord rows without locking table data.
ALTER TYPE "AuthRecordType" ADD VALUE IF NOT EXISTS 'EMAIL_VERIFICATION';
