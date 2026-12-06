import type {
  OAuthIdentity,
  User,
} from "../../../domain/models/auth.models.ts";

export const AUTH_OAUTH_IDENTITY_REPOSITORY = Symbol(
  "AUTH_OAUTH_IDENTITY_REPOSITORY",
);

export interface OAuthIdentityRepository {
  findByProviderAccount(
    provider: string,
    providerAccountId: string,
  ): Promise<OAuthIdentity | null>;
  findByUserId(userId: string): Promise<OAuthIdentity[]>;
  /** Creates both records atomically. A uniqueness conflict leaves both unchanged. */
  createCustomerWithIdentity(
    user: User,
    provider: string,
    providerAccountId: string,
  ): Promise<boolean>;
  linkToUser(
    provider: string,
    providerAccountId: string,
    userId: string,
    providerEmail?: string | null,
  ): Promise<OAuthIdentity>;
}
