import { randomUUID } from "node:crypto";

import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, UserAccessStatus } from "@prisma/client";

import { toPrismaAuthUserRole } from "../src/infrastructure/prisma/prisma-enum-mappers.ts";
import { hashSecretSync } from "../src/platform/security/crypto.utils.ts";
import {
  DEFAULT_SEED_PASSWORD,
  buildSeedUserProfiles,
  resolveTargetDatabaseUrl,
  seedOneUserWithBalance,
} from "./seed-users-with-balances.ts";

const DEMO_ADMIN_EMAIL = "admin@lcsp.vn";
const DEMO_CUSTOMER = {
  index: 0,
  displayName: "Khách hàng Demo",
  email: "customer@lcsp.vn",
  initialCredits: 1_000_000n,
};
const DEMO_DATABASE = "lcsp_demo";

/**
 * Business purpose: Give a fresh demo installation the accounts a reviewer signs in with.
 * Business rules:
 * - Runs only against a loopback database named lcsp_demo, so a developer or production database is never touched.
 * - Creates one demo ADMIN, one demo CUSTOMER and the 50 standard customer profiles, all with DEFAULT_SEED_PASSWORD.
 * - Repeat runs reset demo passwords and never add wallet credit twice.
 * Execution flow:
 * 1. Validate the target database.
 * 2. Upsert the demo administrator.
 * 3. Seed each customer with its wallet and opening ledger entry.
 * Failure cases:
 * - A remote or differently named database aborts before any connection; role conflicts abort that user's transaction.
 * Side effects:
 * - Writes User, BillingWallet and CreditLedgerEntry rows and prints the demo sign-in accounts.
 */
async function main(): Promise<void> {
  const databaseUrl = resolveTargetDatabaseUrl({});
  if (new URL(databaseUrl).pathname !== `/${DEMO_DATABASE}`) {
    throw new Error(`Demo seed only writes to the ${DEMO_DATABASE} database`);
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
  try {
    const adminData = {
      passwordHash: hashSecretSync(DEFAULT_SEED_PASSWORD),
      emailVerified: true,
      failedLoginCount: 0,
      lockUntil: null,
      role: toPrismaAuthUserRole(AUTH_USER_ROLES.admin),
      accessStatus: UserAccessStatus.ACTIVE,
    };
    await prisma.user.upsert({
      where: { email: DEMO_ADMIN_EMAIL },
      create: {
        id: randomUUID(),
        email: DEMO_ADMIN_EMAIL,
        displayName: "Quản trị Demo",
        accessVersion: 1,
        ...adminData,
      },
      update: adminData,
    });

    const customers = [DEMO_CUSTOMER, ...buildSeedUserProfiles()];
    for (const profile of customers) {
      await seedOneUserWithBalance(prisma, profile, DEFAULT_SEED_PASSWORD);
    }

    console.log(
      JSON.stringify({
        admin: DEMO_ADMIN_EMAIL,
        customer: DEMO_CUSTOMER.email,
        customers: customers.length,
        password: DEFAULT_SEED_PASSWORD,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Demo seed failed");
  process.exitCode = 1;
});
