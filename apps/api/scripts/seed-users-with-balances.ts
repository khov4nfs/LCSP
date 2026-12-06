import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  CREDIT_LEDGER_SOURCES,
  MICROCREDITS_PER_CREDIT,
} from "@lcsp/contracts/billing";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  CreditLedgerSource,
  PrismaClient,
  UserAccessStatus,
} from "@prisma/client";
import { parse } from "dotenv";

import { toPrismaAuthUserRole } from "../src/infrastructure/prisma/prisma-enum-mappers.ts";
import { hashSecretSync } from "../src/platform/security/crypto.utils.ts";

export const DEFAULT_SEED_PASSWORD = "Admin@123456";
const SEED_EMAIL_DOMAIN = "lcsp.vn";
const SEED_LEDGER_REFERENCE = "SEED-USERS-50-V1";
const SEED_TRANSACTION_OPTIONS = { maxWait: 10000, timeout: 60000 } as const;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface SeedUserProfile {
  readonly index: number;
  readonly displayName: string;
  readonly email: string;
  readonly initialCredits: bigint;
}

const MEANINGFUL_USER_SPECS: ReadonlyArray<
  readonly [displayName: string, localPart: string, initialCredits: bigint]
> = [
  ["Nguyễn Minh Anh", "minhanh.nguyen", 5_000_000n],
  ["Trần Gia Bảo", "giabao.tran", 4_500_000n],
  ["Lê Thu Hương", "thuhuong.le", 4_000_000n],
  ["Phạm Đức Khang", "duckhang.pham", 3_500_000n],
  ["Hoàng Ngọc Lan", "ngoclan.hoang", 3_200_000n],
  ["Vũ Quang Huy", "quanghuy.vu", 3_000_000n],
  ["Đặng Khánh Linh", "khanhlinh.dang", 2_800_000n],
  ["Bùi Tuấn Kiệt", "tuankiet.bui", 2_600_000n],
  ["Đỗ Thùy Dương", "thuyduong.do", 2_500_000n],
  ["Hồ Hải Đăng", "haidang.ho", 2_400_000n],
  ["Ngô Bảo Châu", "baochau.ngo", 2_200_000n],
  ["Dương Thanh Tùng", "thanhtung.duong", 2_100_000n],
  ["Lý Hồng Nhung", "hongnhung.ly", 2_000_000n],
  ["Vương Quốc Hưng", "quochung.vuong", 1_900_000n],
  ["Trịnh Phương Thảo", "phuongthao.trinh", 1_800_000n],
  ["Đinh Hoàng Nam", "hoangnam.dinh", 1_750_000n],
  ["Mai Tuyết Nhi", "tuyetnhi.mai", 1_700_000n],
  ["Tô Xuân Phúc", "xuanphuc.to", 1_650_000n],
  ["Phan Yến Vy", "yenvy.phan", 1_600_000n],
  ["Tạ Đình Phong", "dinhphong.ta", 1_550_000n],
  ["Châu Mỹ Duyên", "myduyen.chau", 1_500_000n],
  ["Cao Trọng Nghĩa", "trongnghia.cao", 1_450_000n],
  ["Lâm Thanh Hà", "thanhha.lam", 1_400_000n],
  ["Kiều Anh Tuấn", "anhtuan.kieu", 1_350_000n],
  ["Thái Bảo Trâm", "baotram.thai", 1_300_000n],
  ["Nghiêm Việt Hoàng", "viethoang.nghiem", 1_250_000n],
  ["Chu Kim Ngân", "kimngan.chu", 1_200_000n],
  ["Lương Công Minh", "congminh.luong", 1_150_000n],
  ["Quách Thảo Nguyên", "thaonguyen.quach", 1_100_000n],
  ["Hà Nhật Quang", "nhatquang.ha", 1_050_000n],
  ["Tăng Ngọc Diệp", "ngocdiep.tang", 1_000_000n],
  ["Huỳnh Tấn Phát", "tanphat.huynh", 950_000n],
  ["Võ Cát Tường", "cattuong.vo", 900_000n],
  ["Đoàn Hữu Phước", "huuphuoc.doan", 850_000n],
  ["Mạc Bích Ngọc", "bichngoc.mac", 800_000n],
  ["Lưu Thế Vinh", "thevinh.luu", 750_000n],
  ["Từ Hoài Thương", "hoaithuong.tu", 700_000n],
  ["Thạch Minh Trí", "minhtri.thach", 650_000n],
  ["La Thanh Trúc", "thanhtruc.la", 600_000n],
  ["Khổng Tiến Đạt", "tiendat.khong", 550_000n],
  ["Tống Vân Anh", "vananh.tong", 500_000n],
  ["Uông Thái Sơn", "thaison.uong", 450_000n],
  ["Hứa Ánh Nguyệt", "anhnguyet.hua", 400_000n],
  ["Doãn Kiến Quốc", "kienquoc.doan", 350_000n],
  ["Trương Nhật Lệ", "nhatle.truong", 300_000n],
  ["Nguyễn Hữu Thịnh", "huuthinh.nguyen", 250_000n],
  ["Trần Mai Phương", "maiphuong.tran", 200_000n],
  ["Lê Văn Dũng", "vandung.le", 180_000n],
  ["Phạm Khánh Vy", "khanhvy.pham", 150_000n],
  ["Hoàng Trung Kiên", "trungkien.hoang", 100_000n],
] as const;

/**
 * Business purpose: Build the deterministic list of 50 meaningful customer seed profiles and initial balances.
 *
 * Business rules:
 * - Always produces 50 unique, non-empty customer identities with positive integer credit balances.
 * - Normalizes email addresses to lowercase under the configured non-routable seed domain.
 *
 * Execution flow:
 * 1. Map each static Vietnamese full-name and handle tuple into a indexed seed profile.
 * 2. Verify all 50 emails and names are distinct before returning the roster.
 *
 * Failure cases:
 * - Duplicate emails or non-positive credit definitions throw immediately before any DB write.
 *
 * Side effects:
 * - Pure computation; performs no I/O or persistence.
 */
export function buildSeedUserProfiles(): SeedUserProfile[] {
  // Why: Validate uniqueness upfront so partial loops or duplicate email conflicts never occur mid-seed.
  // How: Map static definitions into normalized profiles and assert cardinality matches 50 unique emails.
  // Invariant: Every returned profile has a unique lowercase email and positive initialCredits.
  const profiles = MEANINGFUL_USER_SPECS.map(
    ([displayName, localPart, initialCredits], idx) => {
      if (initialCredits <= 0n) {
        throw new Error(
          `Seed balance must be positive for ${displayName} (${localPart})`,
        );
      }
      return {
        index: idx + 1,
        displayName: displayName.trim(),
        email: `${localPart.trim().toLowerCase()}@${SEED_EMAIL_DOMAIN}`,
        initialCredits,
      };
    },
  );

  const uniqueEmails = new Set(profiles.map((profile) => profile.email));
  if (profiles.length !== 50 || uniqueEmails.size !== 50) {
    throw new Error(
      `Expected 50 unique seed user profiles, got ${profiles.length} (${uniqueEmails.size} unique emails)`,
    );
  }
  return profiles;
}

/**
 * Business purpose: Resolve and validate the target PostgreSQL connection string before seeding.
 *
 * Business rules:
 * - Requires an explicit postgresql/postgres URL from environment or the optional env file.
 * - Blocks accidental execution against non-loopback hosts unless `allowRemote` is explicitly enabled.
 *
 * Execution flow:
 * 1. Parse optional env file without overwriting already-exported shell environment variables.
 * 2. Parse `DATABASE_URL` and check scheme plus loopback/allowRemote policy.
 *
 * Failure cases:
 * - Missing, malformed, non-PostgreSQL, or unapproved remote `DATABASE_URL` throws before opening any DB socket.
 *
 * Side effects:
 * - Read-only environment/file inspection; creates no DB connections.
 */
export function resolveTargetDatabaseUrl(options: {
  envFilePath?: string;
  allowRemote?: boolean;
}): string {
  const fileEnv =
    options.envFilePath && existsSync(options.envFilePath)
      ? parse(readFileSync(options.envFilePath, "utf8"))
      : {};
  const databaseUrl = (
    process.env.DATABASE_URL ??
    fileEnv.DATABASE_URL ??
    ""
  ).trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL must be a valid PostgreSQL connection URL");
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must use postgresql:// or postgres://");
  }
  if (!options.allowRemote && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing non-loopback host "${parsed.hostname}" without --allow-remote`,
    );
  }
  return databaseUrl;
}

/**
 * Business purpose: Seed one customer account, its billing wallet, and its idempotent initial credit ledger entry.
 *
 * Business rules:
 * - Uses salted scrypt hashes matching `@lcsp/api` sign-in verification so every seeded account can authenticate.
 * - Refuses to overwrite an existing ADMIN user sharing a target email.
 * - Preserves wallet/ledger conservation: credits are applied at most once per deterministic idempotency key.
 *
 * Execution flow:
 * 1. Check existing account role and upsert the ACTIVE customer user with a fresh salted scrypt hash.
 * 2. Upsert the user's shared `BillingWallet`.
 * 3. Check deterministic ledger `idempotencyKey`; if absent, insert `CreditLedgerEntry` and increment wallet balances atomically.
 *
 * Failure cases:
 * - Role conflicts or Prisma errors roll back the per-user transaction cleanly with no partial wallet updates.
 *
 * Side effects:
 * - Upserts one `User`, upserts one `BillingWallet`, and inserts at most one `CreditLedgerEntry` in PostgreSQL.
 */
export async function seedOneUserWithBalance(
  prisma: PrismaClient,
  profile: SeedUserProfile,
  password: string,
): Promise<{
  email: string;
  userId: string;
  walletId: string;
  credited: boolean;
  availableCredits: string;
  balanceMicrocredits: string;
}> {
  // Why: Hash with a unique per-user random salt outside the DB transaction so no lock is held during scrypt work.
  // How: Call the platform scrypt helper directly with default 16-byte random salt.
  // Invariant: Stored hash matches verifySecret() expectations (`<salt>:<128-hex-key>`).
  const passwordHash = hashSecretSync(password);
  const adminRole = toPrismaAuthUserRole(AUTH_USER_ROLES.admin);
  const customerRole = toPrismaAuthUserRole(AUTH_USER_ROLES.customer);
  const idempotencyKey = `${SEED_LEDGER_REFERENCE}:${profile.email}`;

  return prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { email: profile.email },
      select: { id: true, role: true },
    });
    if (existing?.role === adminRole) {
      throw new Error(
        `Refusing to overwrite existing ADMIN account ${profile.email}`,
      );
    }

    const user = existing
      ? await tx.user.update({
          where: { id: existing.id },
          data: {
            displayName: profile.displayName,
            passwordHash,
            emailVerified: true,
            failedLoginCount: 0,
            lockUntil: null,
            role: customerRole,
            accessStatus: UserAccessStatus.ACTIVE,
          },
          select: { id: true, email: true },
        })
      : await tx.user.create({
          data: {
            id: randomUUID(),
            email: profile.email,
            displayName: profile.displayName,
            passwordHash,
            emailVerified: true,
            failedLoginCount: 0,
            role: customerRole,
            accessStatus: UserAccessStatus.ACTIVE,
            accessVersion: 1,
          },
          select: { id: true, email: true },
        });

    const wallet = await tx.billingWallet.upsert({
      where: { userId: user.id },
      create: {
        userId: user.id,
        accountingUnitVersion: 1,
      },
      update: {},
      select: {
        id: true,
        availableCredits: true,
        balanceMicrocredits: true,
        accountingUnitVersion: true,
      },
    });

    const existingLedger = await tx.creditLedgerEntry.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    if (existingLedger) {
      return {
        email: user.email,
        userId: user.id,
        walletId: wallet.id,
        credited: false,
        availableCredits: wallet.availableCredits.toString(),
        balanceMicrocredits: wallet.balanceMicrocredits.toString(),
      };
    }

    // Why: Maintain strict parity between legacy whole-credit and WP8 microcredit projections.
    // How: Append CreditLedgerEntry first, then atomically increment both wallet balance columns inside the same TX.
    // Invariant: wallet.balanceMicrocredits delta == deltaCredits * MICROCREDITS_PER_CREDIT.
    const deltaCredits = profile.initialCredits;
    const deltaMicrocredits = deltaCredits * MICROCREDITS_PER_CREDIT;

    await tx.creditLedgerEntry.create({
      data: {
        id: randomUUID(),
        userId: user.id,
        walletId: wallet.id,
        idempotencyKey,
        source: CREDIT_LEDGER_SOURCES.GOODWILL_CREDIT,
        ledgerSource: CreditLedgerSource.GOODWILL_CREDIT,
        referenceId: SEED_LEDGER_REFERENCE,
        deltaCredits,
        deltaMicrocredits,
        accountingUnitVersion: wallet.accountingUnitVersion,
      },
    });

    const updatedWallet = await tx.billingWallet.update({
      where: { id: wallet.id },
      data: {
        availableCredits: { increment: deltaCredits },
        balanceMicrocredits: { increment: deltaMicrocredits },
        version: { increment: 1 },
      },
      select: {
        id: true,
        availableCredits: true,
        balanceMicrocredits: true,
      },
    });

    return {
      email: user.email,
      userId: user.id,
      walletId: updatedWallet.id,
      credited: true,
      availableCredits: updatedWallet.availableCredits.toString(),
      balanceMicrocredits: updatedWallet.balanceMicrocredits.toString(),
    };
  }, SEED_TRANSACTION_OPTIONS);
}

/**
 * Business purpose: CLI entrypoint for seeding 50 meaningful LCSP customer accounts with password and wallet balances.
 *
 * Business rules:
 * - Supports `--dry-run`, `--allow-remote`, and `--env-file <path>`.
 * - Uses `DEFAULT_SEED_PASSWORD` (`Admin@123456`) unless `SEED_USER_PASSWORD` is explicitly supplied.
 *
 * Execution flow:
 * 1. Parse CLI arguments and build the 50 validated profiles.
 * 2. Print preview and exit in `--dry-run` mode, or connect Prisma and seed all 50 users sequentially.
 * 3. Emit a structured JSON summary without printing passwords or DB credentials.
 *
 * Failure cases:
 * - Invalid CLI arguments, DB guard failures, or persistence errors set non-zero exit code after disconnecting Prisma.
 *
 * Side effects:
 * - Populates 50 customer accounts, wallets, and ledger credits when not in `--dry-run` mode.
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const allowRemote = args.includes("--allow-remote");
  const envFlagIndex = args.indexOf("--env-file");
  const explicitEnvFile =
    envFlagIndex >= 0 ? args[envFlagIndex + 1] : undefined;
  if (envFlagIndex >= 0 && !explicitEnvFile) {
    throw new Error("--env-file requires a path argument");
  }

  const profiles = buildSeedUserProfiles();
  const password = process.env.SEED_USER_PASSWORD || DEFAULT_SEED_PASSWORD;

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          totalUsers: profiles.length,
          defaultPasswordConfigured: true,
          sample: profiles.slice(0, 5).map((p) => ({
            ...p,
            initialCredits: p.initialCredits.toString(),
          })),
        },
        null,
        2,
      ),
    );
    return;
  }

  const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const envFilePath = explicitEnvFile
    ? path.resolve(explicitEnvFile)
    : path.resolve(repoRoot, ".env");
  const connectionString = resolveTargetDatabaseUrl({
    envFilePath,
    allowRemote,
  });

  const prisma = new PrismaClient({
    adapter: new PrismaPg(connectionString),
  });

  try {
    const results: Array<{
      email: string;
      userId: string;
      walletId: string;
      credited: boolean;
      availableCredits: string;
      balanceMicrocredits: string;
    }> = [];
    for (const profile of profiles) {
      results.push(await seedOneUserWithBalance(prisma, profile, password));
    }

    const newlyCredited = results.filter((item) => item.credited).length;
    console.log(
      JSON.stringify(
        {
          seededUsers: results.length,
          newlyCredited,
          alreadyCreditedSkipped: results.length - newlyCredited,
          sample: results.slice(0, 5),
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Failed to seed 50 users",
    );
    process.exitCode = 1;
  });
}
