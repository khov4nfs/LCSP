import * as crypto from "node:crypto";
import { AUTH_USER_ROLES, USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";
import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { toPrismaAuthUserRole } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { OAuthIdentityRepository } from "../../application/ports/persistence/oauth-identity.repository.ts";
import type { OAuthStateRepository } from "../../application/ports/persistence/oauth-state.repository.ts";
import type {
  OAuthIdentity,
  OAuthState,
  User,
} from "../../domain/models/auth.models.ts";
import {
  AUTH_RECORD_TYPES,
  authRecordLookupKey,
} from "./auth-record.persistence.ts";
import {
  dateFromEpochMsRequired,
  mapOAuthIdentityRecord,
  mapOAuthStateRecord,
  mapUserRecord,
} from "./prisma-auth.mappers.ts";
import { lockAccountLifecycle } from "./account-lifecycle.lock.ts";

@Injectable()
export class PrismaOAuthStateRepository implements OAuthStateRepository {
  constructor(private readonly prisma: PrismaService) {}

  nextId(): string {
    return crypto.randomUUID();
  }

  async save(state: OAuthState): Promise<void> {
    await this.prisma.authRecord.create({
      data: {
        id: state.id,
        userId: state.userId,
        type: AUTH_RECORD_TYPES.oauthState,
        lookupKey: authRecordLookupKey(
          AUTH_RECORD_TYPES.oauthState,
          state.state,
        ),
        expiresAt: dateFromEpochMsRequired(state.expiresAt),
        metadata: {
          state: state.state,
          nonce: state.nonce,
          provider: state.provider,
          redirectUri: state.redirectUri,
          sessionId: state.sessionId,
        },
      },
    });
  }

  async consumeByState(state: string): Promise<OAuthState | null> {
    try {
      const record = await this.prisma.authRecord.delete({
        where: {
          lookupKey: authRecordLookupKey(AUTH_RECORD_TYPES.oauthState, state),
        },
      });
      return record.type === AUTH_RECORD_TYPES.oauthState
        ? mapOAuthStateRecord(record)
        : null;
    } catch (error) {
      if (isRecordNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }
}

@Injectable()
export class PrismaOAuthIdentityRepository implements OAuthIdentityRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Persist a verified customer together with the OAuth identity that can sign in to it.
   *
   * Business rules:
   * - Accept only verified customers and insert both records as new. Existing owners are never modified.
   * - The unique email and provider identity keys apply across password sign-up and OAuth linking.
   *
   * Execution flow:
   * 1. Confirm the user is a verified customer.
   * 2. Take the shared account lifecycle lock and insert the user and its identity in one transaction.
   *
   * Failure cases:
   * - Return false on uniqueness conflicts after rollback. Invalid users and unexpected storage failures throw.
   *
   * Side effects:
   * - Creates a user and an OAuth identity or leaves both untouched.
   */
  async createCustomerWithIdentity(
    user: User,
    provider: string,
    providerAccountId: string,
  ): Promise<boolean> {
    if (user.role !== AUTH_USER_ROLES.customer || !user.emailVerified) {
      throw new Error("OAuth provisioning requires a verified customer");
    }
    const email = user.email.toString();
    try {
      await this.prisma.$transaction(async (tx) => {
        await lockAccountLifecycle(tx);
        // The nested insert cannot update an existing account or leave an orphan if the identity key already exists.
        await tx.user.create({
          data: {
            id: user.id,
            email,
            passwordHash: user.passwordHash,
            emailVerified: user.emailVerified,
            failedLoginCount: user.failedLoginCount,
            role: toPrismaAuthUserRole(user.role),
            mfaGenerationId: user.mfaGenerationId,
            authRecords: {
              create: {
                id: crypto.randomUUID(),
                type: AUTH_RECORD_TYPES.oauthIdentity,
                lookupKey: authRecordLookupKey(
                  AUTH_RECORD_TYPES.oauthIdentity,
                  provider,
                  providerAccountId,
                ),
                metadata: { provider, providerAccountId, providerEmail: email },
              },
            },
          },
        });
      });
      return true;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      ) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Business purpose: Attach a verified Gmail identity to the existing LCSP account that owns that address.
   *
   * Business rules:
   * - The caller has verified the Google claim. Only the exact registered email of an active, verified account qualifies. Existing roles are retained.
   * - A different Google subject already attached to the account prevents automatic linking.
   * - A Google subject has a single owner across authentication flows.
   *
   * Execution flow:
   * 1. Lock and reload the registered email owner.
   * 2. Verify account eligibility and check previous Google links.
   * 3. Persist the subject and return the account only if that account owns it.
   *
   * Failure cases:
   * - A missing or ineligible account, a different Google link, or ownership by another user returns null.
   *
   * Side effects:
   * - May add one OAuth identity. The existing user, credentials, and MFA configuration are retained.
   */
  async linkVerifiedGmailAccount(
    email: string,
    providerAccountId: string,
  ): Promise<User | null> {
    return this.prisma.$transaction(async (tx) => {
      // Serialize automatic links for this registered email and protect eligibility through persistence.
      const [owner] = await tx.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT "id" FROM "User" WHERE "email" = ${email} FOR NO KEY UPDATE`,
      );
      if (!owner) return null;

      const record = await tx.user.findUniqueOrThrow({
        where: { id: owner.id },
      });
      const user = mapUserRecord(record);
      // Gmail proves mailbox ownership for either role. The existing account keeps its role and MFA policy.
      if (
        !user.emailVerified ||
        user.accessStatus !== USER_ACCESS_STATUSES.active
      ) {
        return null;
      }

      const provider = "google";
      const type = AUTH_RECORD_TYPES.oauthIdentity;
      const lookupKey = authRecordLookupKey(type, provider, providerAccountId);
      const otherIdentity = await tx.authRecord.findFirst({
        where: {
          userId: user.id,
          type,
          lookupKey: { not: lookupKey },
          metadata: { path: ["provider"], equals: provider },
        },
        select: { id: true },
      });
      if (otherIdentity) return null;

      // Insert with ON CONFLICT DO NOTHING so a concurrent link keeps its owner without aborting the transaction.
      await tx.authRecord.createMany({
        data: {
          id: crypto.randomUUID(),
          userId: user.id,
          type,
          lookupKey,
          metadata: { provider, providerAccountId, providerEmail: email },
        },
        skipDuplicates: true,
      });
      const identity = await tx.authRecord.findUnique({
        where: { lookupKey },
        select: { userId: true },
      });
      return identity?.userId === user.id ? user : null;
    });
  }

  async findByProviderAccount(
    provider: string,
    providerAccountId: string,
  ): Promise<OAuthIdentity | null> {
    const record = await this.prisma.authRecord.findUnique({
      where: {
        lookupKey: authRecordLookupKey(
          AUTH_RECORD_TYPES.oauthIdentity,
          provider,
          providerAccountId,
        ),
      },
    });
    return record?.type === AUTH_RECORD_TYPES.oauthIdentity
      ? mapOAuthIdentityRecord(record)
      : null;
  }

  async findByUserId(userId: string): Promise<OAuthIdentity[]> {
    const records = await this.prisma.authRecord.findMany({
      where: {
        userId,
        type: AUTH_RECORD_TYPES.oauthIdentity,
      },
      orderBy: {
        createdAt: "asc",
      },
    });
    return records.map(mapOAuthIdentityRecord);
  }

  async linkToUser(
    provider: string,
    providerAccountId: string,
    userId: string,
    providerEmail?: string | null,
  ): Promise<OAuthIdentity> {
    const lookupKey = authRecordLookupKey(
      AUTH_RECORD_TYPES.oauthIdentity,
      provider,
      providerAccountId,
    );
    // Why: Persist providerEmail in AuthRecord.metadata so GET /auth/oauth/identities returns the real linked Google email without a schema migration.
    const metadata = providerEmail
      ? { provider, providerAccountId, providerEmail }
      : { provider, providerAccountId };
    const record = await this.prisma.authRecord.upsert({
      where: { lookupKey },
      create: {
        id: crypto.randomUUID(),
        userId,
        type: AUTH_RECORD_TYPES.oauthIdentity,
        lookupKey,
        metadata,
      },
      update: {},
    });
    return mapOAuthIdentityRecord(record);
  }
}

function isRecordNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2025"
  );
}
