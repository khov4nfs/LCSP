import assert from "node:assert/strict";
import test from "node:test";

import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  CREDIT_LEDGER_SOURCES,
  MICROCREDITS_PER_CREDIT,
} from "@lcsp/contracts/billing";

import { verifySecretSync } from "../src/platform/security/crypto.utils.ts";
import {
  buildSeedUserProfiles,
  DEFAULT_SEED_PASSWORD,
  resolveTargetDatabaseUrl,
  seedOneUserWithBalance,
} from "./seed-users-with-balances.ts";

void test("buildSeedUserProfiles generates 50 unique meaningful names, emails, and positive balances", () => {
  const profiles = buildSeedUserProfiles();
  assert.equal(profiles.length, 50);

  const uniqueEmails = new Set(profiles.map((p) => p.email));
  const uniqueNames = new Set(profiles.map((p) => p.displayName));
  assert.equal(uniqueEmails.size, 50);
  assert.equal(uniqueNames.size, 50);

  for (const profile of profiles) {
    assert.ok(profile.displayName.length >= 4);
    assert.match(profile.email, /^[a-z]+\.[a-z]+@lcsp\.vn$/);
    assert.ok(profile.initialCredits > 0n);
  }
});

void test("DEFAULT_SEED_PASSWORD matches Admin@123456", () => {
  assert.equal(DEFAULT_SEED_PASSWORD, "Admin@123456");
});

void test("resolveTargetDatabaseUrl refuses non-loopback host unless allowRemote is set", () => {
  const prev = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL =
      "postgresql://user:pass@db.example.com:5432/lcsp_prod";
    assert.throws(
      () => resolveTargetDatabaseUrl({ allowRemote: false }),
      /Refusing non-loopback host/,
    );
    assert.equal(
      resolveTargetDatabaseUrl({ allowRemote: true }),
      "postgresql://user:pass@db.example.com:5432/lcsp_prod",
    );
  } finally {
    if (prev === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prev;
    }
  }
});

void test("seedOneUserWithBalance hashes password with scrypt, creates wallet/ledger atomically, and skips duplicate credit on replay", async () => {
  const profiles = buildSeedUserProfiles();
  const target = profiles[0];
  // Wrap mutable test records so TypeScript does not narrow nulls across mock callback closures.
  const state: {
    user: Record<string, unknown> | null;
    ledger: Record<string, unknown> | null;
    wallet: {
      id: string;
      availableCredits: bigint;
      balanceMicrocredits: bigint;
      accountingUnitVersion: number;
      version: number;
    };
  } = {
    user: null,
    ledger: null,
    wallet: {
      id: "wallet-1",
      availableCredits: 0n,
      balanceMicrocredits: 0n,
      accountingUnitVersion: 1,
      version: 0,
    },
  };

  const prisma = {
    $transaction: <T>(work: (tx: unknown) => Promise<T>) =>
      work({
        user: {
          findUnique: () =>
            Promise.resolve(
              state.user ? { id: state.user.id, role: state.user.role } : null,
            ),
          create: ({ data }: { data: Record<string, unknown> }) => {
            state.user = data;
            return Promise.resolve({ id: data.id, email: data.email });
          },
          update: ({ data }: { data: Record<string, unknown> }) => {
            state.user = { ...state.user, ...data };
            return Promise.resolve({
              id: state.user.id,
              email: target.email,
            });
          },
        },
        billingWallet: {
          upsert: () => Promise.resolve(state.wallet),
          update: ({
            data,
          }: {
            data: {
              availableCredits: { increment: bigint };
              balanceMicrocredits: { increment: bigint };
            };
          }) => {
            state.wallet = {
              ...state.wallet,
              availableCredits:
                state.wallet.availableCredits + data.availableCredits.increment,
              balanceMicrocredits:
                state.wallet.balanceMicrocredits +
                data.balanceMicrocredits.increment,
              version: state.wallet.version + 1,
            };
            return Promise.resolve(state.wallet);
          },
        },
        creditLedgerEntry: {
          findUnique: () =>
            Promise.resolve(state.ledger ? { id: state.ledger.id } : null),
          create: ({ data }: { data: Record<string, unknown> }) => {
            state.ledger = data;
            return Promise.resolve(data);
          },
        },
      }),
  };

  const first = await seedOneUserWithBalance(
    prisma as never,
    target,
    DEFAULT_SEED_PASSWORD,
  );
  assert.equal(first.credited, true);
  assert.equal(first.availableCredits, target.initialCredits.toString());
  assert.equal(
    first.balanceMicrocredits,
    (target.initialCredits * MICROCREDITS_PER_CREDIT).toString(),
  );
  assert.equal(state.user?.role, AUTH_USER_ROLES.customer.toUpperCase());
  assert.equal(
    verifySecretSync(DEFAULT_SEED_PASSWORD, state.user?.passwordHash),
    true,
  );
  assert.equal(state.ledger?.source, CREDIT_LEDGER_SOURCES.GOODWILL_CREDIT);

  // Re-running with the same user must remain idempotent and never double-credit.
  const second = await seedOneUserWithBalance(
    prisma as never,
    target,
    DEFAULT_SEED_PASSWORD,
  );
  assert.equal(second.credited, false);
  assert.equal(second.availableCredits, target.initialCredits.toString());
});
