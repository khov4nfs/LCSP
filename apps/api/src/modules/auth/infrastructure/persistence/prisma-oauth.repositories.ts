import * as crypto from "node:crypto";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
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
