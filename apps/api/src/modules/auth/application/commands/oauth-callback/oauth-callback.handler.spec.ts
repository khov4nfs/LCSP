import { AUDIT_DECISIONS } from "@lcsp/contracts/audit";
import {
  AUTH_ERROR_CODES,
  AUTH_USER_ROLES,
  USER_ACCESS_STATUSES,
  AUTH_LEGACY_AUDIT_EVENT_TYPES,
  oauthCallbackSchema,
} from "@lcsp/contracts/auth";
import { describe, expect, it, jest } from "@jest/globals";
import { AuthApplicationError } from "../../errors/auth-application.error.ts";
import { HttpException } from "@nestjs/common";
import { ZodValidationPipe } from "../../../../../platform/http/pipes/zod-validation.pipe.ts";

import {
  OAuthIdentity,
  OAuthState,
  User,
} from "../../../domain/models/auth.models.ts";
import type {
  OAuthCallbackClaims,
  OAuthProvider,
} from "../../../infrastructure/oauth/oauth-provider.interface.ts";
import type {
  AuditEventRepository,
  MfaEnrollmentRepository,
  OAuthIdentityRepository,
  OAuthStateRepository,
  SessionRepository,
  UserRepository,
} from "../../ports/persistence/index.ts";
import type { OAuthProviderRegistry } from "../../../infrastructure/oauth/oauth-provider.registry.ts";
import { AuthSupportService } from "../../services/auth/auth-support.service.ts";
import { OAuthLinkCallbackCommand } from "../oauth-link-callback/oauth-link-callback.command.ts";
import { OAuthLinkCallbackHandler } from "../oauth-link-callback/oauth-link-callback.handler.ts";
import { OAuthCallbackCommand } from "./oauth-callback.command.ts";
import { OAuthCallbackHandler } from "./oauth-callback.handler.ts";

const EXPECTED_ISSUER = "https://issuer.example";
const EXPECTED_AUDIENCE = "expected-audience";
const CORRECT_NONCE = "correct-nonce";

class StubOidcProvider implements OAuthProvider {
  // Let the same verifier exercise both existing links and Google's signup path.
  constructor(readonly name = "stub-oidc") {}
  expectedIssuer: string | null = EXPECTED_ISSUER;
  expectedAudience: string | null = EXPECTED_AUDIENCE;
  claims: OAuthCallbackClaims = {
    providerAccountId: "acct-1",
    nonce: CORRECT_NONCE,
    issuer: EXPECTED_ISSUER,
    audience: EXPECTED_AUDIENCE,
    expiresAt: Date.now() + 60_000,
  };

  buildAuthorizationUrl(): string {
    return "https://issuer.example/authorize";
  }

  handleCallback(): Promise<OAuthCallbackClaims> {
    return Promise.resolve(this.claims);
  }
}

function makeUser(
  overrides: Partial<Parameters<typeof User.rehydrate>[0]> = {},
) {
  return User.rehydrate({
    id: "user-1",
    email: "oidc-user@acme.test",
    passwordHash: "unused",
    emailVerified: true,
    failedLoginCount: 0,
    ...overrides,
  });
}

function makeState(
  overrides: Partial<Parameters<typeof OAuthState.rehydrate>[0]> = {},
) {
  return OAuthState.rehydrate({
    id: "state-1",
    state: "state-value",
    nonce: CORRECT_NONCE,
    provider: "stub-oidc",
    redirectUri: "https://app.example/callback",
    expiresAt: Date.now() + 60_000,
    ...overrides,
  });
}

function makeIdentity(
  overrides: Partial<Parameters<typeof OAuthIdentity.rehydrate>[0]> = {},
) {
  return OAuthIdentity.rehydrate({
    id: "identity-1",
    userId: "user-1",
    provider: "stub-oidc",
    providerAccountId: "acct-1",
    createdAt: Date.now(),
    ...overrides,
  });
}

type MockRepositories = {
  users: UserRepository;
  sessions: SessionRepository;
  auditEvents: AuditEventRepository;
  mfaEnrollments: MfaEnrollmentRepository;
  oauthStates: OAuthStateRepository;
  oauthIdentities: OAuthIdentityRepository;
  auditRecords: Record<string, unknown>[];
};

function buildRepositories(input: {
  oauthState: OAuthState | null;
  identity: OAuthIdentity | null;
  user: User | null;
}): MockRepositories {
  const auditRecords: Record<string, unknown>[] = [];
  let consumed = false;

  const repositories = {
    users: {
      nextId: () => "unused",
      recordFailedLoginAttempt: () => Promise.resolve(input.user),
      clearFailedLoginsIfCredentialsCurrent: () => Promise.resolve(input.user),
      updateProfile: () => Promise.resolve(),
      setMfaRequired: () => Promise.resolve(true),
      findById: (id: string) =>
        Promise.resolve(input.user && input.user.id === id ? input.user : null),
      findByEmail: () => Promise.resolve(null),
      findByRecoveryEmail: () => Promise.resolve(null),
      findByPrimaryEmail: () => Promise.resolve(null),
    },
    sessions: {
      nextId: () => "session-1",
      save: () => Promise.resolve(),
      findById: () => Promise.resolve(null),
      findByFingerprint: () => Promise.resolve(null),
      revokeOwned: () => Promise.resolve(true),
      revokeAllForUser: () => Promise.resolve(),
    },

    auditEvents: {
      append: (event: Record<string, unknown>): Promise<void> => {
        auditRecords.push(event);
        return Promise.resolve();
      },
    },
    mfaEnrollments: {
      findByUserId: () => Promise.resolve(null),
      save: () => Promise.resolve(),
      markVerifiedIfCurrent: () => Promise.resolve(true),
      deleteByUserId: () => Promise.resolve(),
    },
    mfaRateLimits: {
      findByUserId: () => Promise.resolve(null),
      save: () => Promise.resolve(),
      resetByUserId: () => Promise.resolve(),
      recordFailedAttempt: () => {
        throw new Error("not used in this test");
      },
    },
    mfaOtpUsed: {
      isUsed: () => Promise.resolve(false),
      tryMarkUsed: () => Promise.resolve(true),
      deleteByUserId: () => Promise.resolve(),
      pruneOlderThan: () => Promise.resolve(),
    },
    mfaRecoveryCodes: {
      nextId: () => "unused",
      nextBatchId: () => "unused",
      hasActiveForUser: () => Promise.resolve(false),
      replaceForUser: () => Promise.resolve(),
      revokeActiveForUser: () => Promise.resolve(),
      tryConsume: () => Promise.resolve(false),
    },
    recoveryRequests: {
      nextId: () => "unused",
      save: () => Promise.resolve(),
      findByFingerprint: () => Promise.resolve(null),
    },
    oauthStates: {
      nextId: () => "unused",
      save: () => Promise.resolve(),
      consumeByState: () => {
        if (consumed || !input.oauthState) return Promise.resolve(null);
        consumed = true;
        return Promise.resolve(input.oauthState);
      },
    },
    oauthIdentities: {
      // Default to a conflict so existing-account cases cannot create a customer accidentally.
      createCustomerWithIdentity: () => Promise.resolve(false),
      // Tests opt in explicitly when a Gmail address has an eligible owner.
      linkVerifiedGmailAccount: (): Promise<User | null> =>
        Promise.resolve(null),
      findByProviderAccount: () => Promise.resolve(input.identity),
      findByUserId: (userId: string) =>
        Promise.resolve(
          input.identity && input.identity.userId === userId
            ? [input.identity]
            : [],
        ),
      linkToUser: (
        provider: string,
        providerAccountId: string,
        userId: string,
      ): Promise<OAuthIdentity> =>
        Promise.resolve(
          OAuthIdentity.rehydrate({
            id: "linked-identity-1",
            provider,
            providerAccountId,
            userId,
            createdAt: Date.now(),
          }),
        ),
    },
  };

  return Object.assign(repositories, { auditRecords });
}

function buildProviderRegistry(
  provider: StubOidcProvider,
): OAuthProviderRegistry {
  return {
    resolve: (name: string) => (name === provider.name ? provider : null),
  } as unknown as OAuthProviderRegistry;
}

function buildLoginHarness(
  input: {
    oauthState?: OAuthState | null;
    identity?: OAuthIdentity | null;
    user?: User | null;
    provider?: StubOidcProvider;
  } = {},
) {
  const provider = input.provider ?? new StubOidcProvider();
  const repositories = buildRepositories({
    oauthState: input.oauthState === undefined ? makeState() : input.oauthState,
    identity: input.identity === undefined ? makeIdentity() : input.identity,
    user: input.user === undefined ? makeUser() : input.user,
  });
  const support = new AuthSupportService({
    write: (event: Record<string, unknown>) => {
      repositories.auditRecords.push(event);
      return Promise.resolve();
    },
  } as never);
  const handler = new OAuthCallbackHandler(
    support,
    repositories.oauthStates,
    repositories.oauthIdentities,
    repositories.users,
    repositories.sessions,
    repositories.mfaEnrollments,
    buildProviderRegistry(provider),
  );

  return { handler, provider, repositories };
}

describe("OAuthCallbackHandler", () => {
  // Cover first-time Google sign-in without depending on a live provider or database.
  it("provisions and signs in a verified customer for a new Google identity", async () => {
    const provider = new StubOidcProvider("google");
    provider.claims = {
      ...provider.claims,
      email: " New.Customer@Example.com ",
      emailVerified: true,
    };
    const { handler, repositories } = buildLoginHarness({
      provider,
      oauthState: makeState({ provider: "google" }),
      identity: null,
      user: null,
    });
    const createCustomerWithIdentity = jest
      .spyOn(repositories.oauthIdentities, "createCustomerWithIdentity")
      .mockResolvedValue(true);
    const save = jest.spyOn(repositories.sessions, "save");

    await expect(
      handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "google",
        }),
      ),
    ).resolves.toMatchObject({ ok: true, mfa_required: false });

    const [customer, identityProvider, subject] =
      createCustomerWithIdentity.mock.calls[0];
    expect(customer.email.toString()).toBe("new.customer@example.com");
    expect(customer.emailVerified).toBe(true);
    expect(customer.role).toBe(AUTH_USER_ROLES.customer);
    expect([identityProvider, subject]).toEqual(["google", "acct-1"]);
    expect(save).toHaveBeenCalledTimes(1);
  });

  // A verified Gmail identity should reuse the password account and its MFA policy.
  it("signs in to the existing customer for a verified matching Gmail address", async () => {
    const provider = new StubOidcProvider("google");
    provider.claims = {
      ...provider.claims,
      email: " Existing.Customer@Gmail.com ",
      emailVerified: true,
    };
    const user = makeUser({
      email: "existing.customer@gmail.com",
      mfaRequired: true,
    });
    const { handler, repositories } = buildLoginHarness({
      provider,
      oauthState: makeState({ provider: "google" }),
      identity: null,
      user,
    });
    const link = jest
      .spyOn(repositories.oauthIdentities, "linkVerifiedGmailAccount")
      .mockResolvedValue(user);
    const createCustomer = jest.spyOn(
      repositories.oauthIdentities,
      "createCustomerWithIdentity",
    );
    const save = jest.spyOn(repositories.sessions, "save");

    await expect(
      handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "google",
        }),
      ),
    ).resolves.toMatchObject({ ok: true, mfa_required: true });
    expect(link).toHaveBeenCalledWith("existing.customer@gmail.com", "acct-1");
    expect(createCustomer).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].userId).toBe(user.id);
  });

  // Neither third-party email nor unverified Gmail proves current mailbox ownership.
  it.each([
    ["customer@example.com", true],
    ["customer@gmail.com", false],
  ])(
    "does not auto-link %s with verification %s",
    async (email, emailVerified) => {
      const provider = new StubOidcProvider("google");
      provider.claims = { ...provider.claims, email, emailVerified };
      const { handler, repositories } = buildLoginHarness({
        provider,
        oauthState: makeState({ provider: "google" }),
        identity: null,
      });
      const link = jest.spyOn(
        repositories.oauthIdentities,
        "linkVerifiedGmailAccount",
      );

      await expect(
        handler.execute(
          new OAuthCallbackCommand({
            code: "good-code",
            state: "state-value",
            provider: "google",
          }),
        ),
      ).rejects.toMatchObject({ code: AUTH_ERROR_CODES.accountNotFound });
      expect(link).not.toHaveBeenCalled();
    },
  );

  // If another callback committed the same identity, issue the session for its owner.
  it("resolves a provisioning conflict by Google subject", async () => {
    const provider = new StubOidcProvider("google");
    provider.claims = {
      ...provider.claims,
      email: "oidc-user@acme.test",
      emailVerified: true,
    };
    const { handler, repositories } = buildLoginHarness({
      provider,
      oauthState: makeState({ provider: "google" }),
      identity: null,
    });
    const findIdentity = jest
      .spyOn(repositories.oauthIdentities, "findByProviderAccount")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeIdentity({ provider: "google" }));

    await expect(
      handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "google",
        }),
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(findIdentity).toHaveBeenNthCalledWith(2, "google", "acct-1");
    expect(repositories.auditRecords).toContainEqual(
      expect.objectContaining({
        event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLoginSucceeded,
        actor_id: "user-1",
      }),
    );
  });
  it("denies a suspended account even with a valid OAuth identity and provider claims", async () => {
    const { handler, repositories } = buildLoginHarness({
      user: makeUser({ accessStatus: USER_ACCESS_STATUSES.suspended }),
    });
    const save = jest.spyOn(repositories.sessions, "save");
    let thrown: unknown;
    try {
      await handler.execute(
        new OAuthCallbackCommand(
          { code: "good-code", state: "state-value", provider: "stub-oidc" },
          { correlationId: "suspended-oauth" },
        ),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AuthApplicationError);
    expect(thrown).toMatchObject({ code: AUTH_ERROR_CODES.accountSuspended });
    expect(save).not.toHaveBeenCalled();
  });

  it("succeeds when nonce, issuer, audience, expiry, identity, and user are valid", async () => {
    const { handler, repositories } = buildLoginHarness();

    const result = await handler.execute(
      new OAuthCallbackCommand(
        { code: "good-code", state: "state-value", provider: "stub-oidc" },
        { correlationId: "corr-1" },
      ),
    );

    expect("ok" in result && result.ok).toBe(true);
    expect(repositories.auditRecords).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLoginSucceeded,
          actor_id: "user-1",
          decision: AUDIT_DECISIONS.allow,
          correlationId: "corr-1",
        }),
      ]),
    );
    expect(JSON.stringify(repositories.auditRecords)).not.toMatch(
      /access_token|refresh_token/i,
    );
  });

  it("rejects invalid claims without leaking provider detail", async () => {
    const provider = new StubOidcProvider();
    provider.claims = {
      ...provider.claims,
      nonce: "wrong-nonce",
    };
    const { handler, repositories } = buildLoginHarness({ provider });

    let thrown: unknown;
    try {
      await handler.execute(
        new OAuthCallbackCommand(
          { code: "good-code", state: "state-value", provider: "stub-oidc" },
          { correlationId: "corr-2" },
        ),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AuthApplicationError);
    expect(thrown).toMatchObject({
      code: AUTH_ERROR_CODES.oauthCallbackInvalid,
    });

    expect(repositories.auditRecords[0]).toMatchObject({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLoginFailed,
      decision: AUDIT_DECISIONS.deny,
      reason_code: AUTH_ERROR_CODES.oauthCallbackInvalid,
      correlationId: "corr-2",
    });
  });

  it("rejects missing callback parameters", () => {
    const pipe = new ZodValidationPipe(oauthCallbackSchema);
    expect(() =>
      pipe.transform({
        code: "",
        state: "state-value",
        provider: "stub-oidc",
      }),
    ).toThrow(HttpException);

    try {
      pipe.transform({
        code: "",
        state: "state-value",
        provider: "stub-oidc",
      });
    } catch (err) {
      expect((err as HttpException).getResponse()).toMatchObject({
        problem: { code: AUTH_ERROR_CODES.validationFailed },
      });
    }
  });

  it("rejects unknown, expired, replayed, and link-flow states", async () => {
    for (const oauthState of [
      null,
      makeState({ expiresAt: Date.now() - 1_000 }),
      makeState({ userId: "user-1", sessionId: "session-1" }),
    ]) {
      const { handler } = buildLoginHarness({ oauthState });

      let thrown: unknown;
      try {
        await handler.execute(
          new OAuthCallbackCommand(
            { code: "good-code", state: "state-value", provider: "stub-oidc" },
            { correlationId: "corr-state" },
          ),
        );
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(AuthApplicationError);
      expect(thrown).toMatchObject({
        code: AUTH_ERROR_CODES.oauthStateInvalid,
      });
    }

    const replayHarness = buildLoginHarness();
    await replayHarness.handler.execute(
      new OAuthCallbackCommand({
        code: "good-code",
        state: "state-value",
        provider: "stub-oidc",
      }),
    );
    let replayThrown: unknown;
    try {
      await replayHarness.handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "stub-oidc",
        }),
      );
    } catch (err) {
      replayThrown = err;
    }
    expect(replayThrown).toBeInstanceOf(AuthApplicationError);
    expect(replayThrown).toMatchObject({
      code: AUTH_ERROR_CODES.oauthStateInvalid,
    });
  });

  it("rejects missing identity or unverified user email", async () => {
    let missingIdentityThrown: unknown;
    try {
      await buildLoginHarness({
        identity: null,
      }).handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "stub-oidc",
        }),
      );
    } catch (err) {
      missingIdentityThrown = err;
    }
    expect(missingIdentityThrown).toBeInstanceOf(AuthApplicationError);
    expect(missingIdentityThrown).toMatchObject({
      code: AUTH_ERROR_CODES.accountNotFound,
    });

    let unverifiedUserThrown: unknown;
    try {
      await buildLoginHarness({
        user: makeUser({ emailVerified: false }),
      }).handler.execute(
        new OAuthCallbackCommand({
          code: "good-code",
          state: "state-value",
          provider: "stub-oidc",
        }),
      );
    } catch (err) {
      unverifiedUserThrown = err;
    }
    expect(unverifiedUserThrown).toBeInstanceOf(AuthApplicationError);
    expect(unverifiedUserThrown).toMatchObject({
      code: AUTH_ERROR_CODES.accountNotFound,
    });
  });
});

describe("OAuthLinkCallbackHandler", () => {
  function buildLinkHarness(
    input: {
      oauthState?: OAuthState | null;
      identity?: OAuthIdentity | null;
      provider?: StubOidcProvider;
    } = {},
  ) {
    const provider = input.provider ?? new StubOidcProvider();
    const repositories = buildRepositories({
      oauthState:
        input.oauthState === undefined
          ? makeState({
              redirectUri:
                "https://app.example/api/auth/oauth/link/callback/stub-oidc",
              userId: "user-1",
              sessionId: "session-1",
            })
          : input.oauthState,
      identity: input.identity === undefined ? null : input.identity,
      user: makeUser(),
    });
    const support = new AuthSupportService({
      write: (event: Record<string, unknown>) => {
        repositories.auditRecords.push(event);
        return Promise.resolve();
      },
    } as never);
    const handler = new OAuthLinkCallbackHandler(
      support,
      repositories.oauthStates,
      repositories.oauthIdentities,
      buildProviderRegistry(provider),
    );
    return { handler, repositories };
  }

  it("links a verified provider account for the authenticated user", async () => {
    const { handler, repositories } = buildLinkHarness();
    const linkToUser = jest.spyOn(repositories.oauthIdentities, "linkToUser");

    const result = await handler.execute(
      new OAuthLinkCallbackCommand(
        { code: "good-code", state: "state-value", provider: "stub-oidc" },
        "user-1",
        "session-1",
        { correlationId: "corr-link" },
      ),
    );

    expect("ok" in result && result.ok).toBe(true);
    expect(linkToUser).toHaveBeenCalledWith(
      "stub-oidc",
      "acct-1",
      "user-1",
      undefined,
    );
    expect(repositories.auditRecords[0]).toMatchObject({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLinkSucceeded,
      actor_id: "user-1",
      decision: AUDIT_DECISIONS.allow,
      correlationId: "corr-link",
      linked: true,
    });
  });

  it("rejects a link state bound to another session", async () => {
    const { handler, repositories } = buildLinkHarness();

    let thrown: unknown;
    try {
      await handler.execute(
        new OAuthLinkCallbackCommand(
          { code: "good-code", state: "state-value", provider: "stub-oidc" },
          "user-1",
          "different-session",
          { correlationId: "corr-link-deny" },
        ),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AuthApplicationError);
    expect(thrown).toMatchObject({ code: AUTH_ERROR_CODES.oauthStateInvalid });
    expect(repositories.auditRecords[0]).toMatchObject({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLinkFailed,
      decision: AUDIT_DECISIONS.deny,
      correlationId: "corr-link-deny",
    });
  });

  it("rejects a provider account already linked to another user", async () => {
    const { handler } = buildLinkHarness({
      identity: makeIdentity({ userId: "other-user" }),
    });

    let thrown: unknown;
    try {
      await handler.execute(
        new OAuthLinkCallbackCommand(
          { code: "good-code", state: "state-value", provider: "stub-oidc" },
          "user-1",
          "session-1",
          { correlationId: "corr-link-conflict" },
        ),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AuthApplicationError);
    expect(thrown).toMatchObject({
      code: AUTH_ERROR_CODES.oauthCallbackInvalid,
    });
  });

  it("returns linked: false when account is already linked to the same user (idempotent)", async () => {
    const { handler, repositories } = buildLinkHarness({
      identity: makeIdentity({ userId: "user-1" }),
    });
    const linkToUser = jest.spyOn(repositories.oauthIdentities, "linkToUser");

    const result = await handler.execute(
      new OAuthLinkCallbackCommand(
        { code: "good-code", state: "state-value", provider: "stub-oidc" },
        "user-1",
        "session-1",
        { correlationId: "corr-link-idempotent" },
      ),
    );

    expect("ok" in result && result.ok).toBe(true);
    expect(result.linked).toBe(false);
    expect(linkToUser).not.toHaveBeenCalled();
    expect(repositories.auditRecords[0]).toMatchObject({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLinkSucceeded,
      actor_id: "user-1",
      decision: AUDIT_DECISIONS.allow,
      correlationId: "corr-link-idempotent",
      linked: false,
    });
  });

  it("rejects when concurrent linking returns an identity owned by a different user", async () => {
    const { handler, repositories } = buildLinkHarness({
      identity: null,
    });
    // Simulate race condition: upsert returns identity owned by someone else
    jest
      .spyOn(repositories.oauthIdentities, "linkToUser")
      .mockResolvedValue(makeIdentity({ userId: "concurrent-other-user" }));

    let thrown: unknown;
    try {
      await handler.execute(
        new OAuthLinkCallbackCommand(
          { code: "good-code", state: "state-value", provider: "stub-oidc" },
          "user-1",
          "session-1",
          { correlationId: "corr-link-race" },
        ),
      );
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(AuthApplicationError);
    expect(thrown).toMatchObject({
      code: AUTH_ERROR_CODES.oauthCallbackInvalid,
    });
    expect(repositories.auditRecords[0]).toMatchObject({
      event_type: AUTH_LEGACY_AUDIT_EVENT_TYPES.oauthLinkFailed,
      decision: AUDIT_DECISIONS.deny,
      correlationId: "corr-link-race",
    });
  });
});
