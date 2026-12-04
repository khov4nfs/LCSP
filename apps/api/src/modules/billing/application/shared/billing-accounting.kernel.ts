import { Inject, Injectable } from "@nestjs/common";
import {
  CREDIT_LEDGER_SOURCES,
  MICROCREDITS_PER_CREDIT,
  type CreditLedgerSource,
} from "@lcsp/contracts/billing";
import {
  BillingIdempotencyConflictError,
  BillingConcurrencyError,
  InsufficientCreditError,
  OwnershipMismatchError,
} from "../../domain/billing.errors.js";
import { calculateBillingProjection } from "../../domain/billing-projection.js";
import type {
  BillingTransactionPort,
  BillingTransactionRepositories,
  LedgerRecord,
} from "../../domain/repositories/billing-transaction.port.js";
import { BILLING_TRANSACTION_PORT } from "../../domain/repositories/billing-transaction.port.js";

@Injectable()
export class BillingAccountingKernel {
  constructor(
    @Inject(BILLING_TRANSACTION_PORT)
    private readonly transactions: BillingTransactionPort,
  ) {}
  getOrCreateWallet(userId: string) {
    return this.transactions.runForUser(userId, ({ wallet }) =>
      wallet.getOrCreateForUser(userId),
    );
  }
  /**
   * Business purpose: Append an idempotent credit or debit ledger entry for a user wallet
   *   and synchronize the wallet projection inside a serialized user transaction.
   *
   * Business rules:
   * - Wallet must belong to the target user; non-idempotent replays with differing amounts or
   *   sources fail closed with BillingIdempotencyConflictError.
   * - Available balance after the entry must remain non-negative (`>= 0n`) for legacy appends.
   * - Optional WP8 shadow microcredit fields (`deltaMicrocredits`, `ledgerSource`,
   *   `accountingUnitVersion`) are persisted when supplied without breaking legacy callers.
   *
   * Execution flow:
   * 1. Open a serialized per-user transaction via `BillingTransactionPort.runForUser`.
   * 2. Delegate wallet ownership validation, idempotency check, ledger append, and wallet
   *    CAS projection update to `append`.
   *
   * Failure cases:
   * - Throws OwnershipMismatchError if the wallet is missing or owned by another user.
   * - Throws BillingIdempotencyConflictError on conflicting idempotency replay.
   * - Throws InsufficientCreditError or BillingConcurrencyError on balance/CAS failure.
   *
   * Side effects:
   * - Persists one `CreditLedgerEntry` and updates `BillingWallet` projection atomically.
   */
  appendLedger(i: {
    userId: string;
    walletId: string;
    deltaCredits: bigint;
    deltaMicrocredits?: bigint;
    accountingUnitVersion?: number;
    idempotencyKey: string;
    source: string;
    ledgerSource?: CreditLedgerSource;
    referenceId?: string;
    billingOrderId?: string;
  }) {
    return this.transactions.runForUser(i.userId, (r) => this.append(r, i));
  }
  /**
   * Business purpose: Credit a prepaid billing order inside the caller's transaction while
   *   dual-writing WP8 shadow microcredit ledger and wallet fields (`1 credit = 1,000,000 microcredits`)
   *   and preserving the wallet's current `accountingUnitVersion`.
   *
   * Business rules:
   * - Canonical source and `ledgerSource` are fixed to `CREDIT_LEDGER_SOURCES.BILLING_ORDER_CREDIT`.
   * - `deltaMicrocredits` equals `creditUnits * MICROCREDITS_PER_CREDIT`.
   * - Preserves the target wallet's `accountingUnitVersion` (`2` stays `2` post-cutover; `1` stays `1` pre-cutover).
   * - Reuses the deterministic `billing-order:<orderId>:credit` idempotency key so duplicate
   *   settlement attempts replay safely or fail closed on amount conflict.
   *
   * Execution flow:
   * 1. Compute exact integer `deltaMicrocredits` from `input.creditUnits * MICROCREDITS_PER_CREDIT`.
   * 2. Delegate to `append` using the caller-provided transaction repositories (`repos`) without
   *    forcing an `accountingUnitVersion` override so `append` preserves the wallet's version.
   *
   * Failure cases:
   * - Propagates OwnershipMismatchError, BillingIdempotencyConflictError, or BillingConcurrencyError
   *   from `append` to abort the enclosing transaction atomically.
   *
   * Side effects:
   * - Persists one `CreditLedgerEntry` with shadow microcredits and updates `BillingWallet`
   *   `availableCredits` and `balanceMicrocredits` inside `repos` while preserving `accountingUnitVersion`.
   */
  creditOrderInTransaction(
    repos: BillingTransactionRepositories,
    input: {
      userId: string;
      walletId: string;
      orderId: string;
      creditUnits: bigint;
    },
  ) {
    // Why: Top-ups can occur both before cutover (accountingUnitVersion = 1) and after cutover
    // (accountingUnitVersion = 2); hardcoding 1 silently downgrades cutover wallets back to v1.
    // How: Omit accountingUnitVersion here so append() resolves it from the locked wallet row,
    // while still dual-writing deltaMicrocredits and CREDIT_LEDGER_SOURCES.BILLING_ORDER_CREDIT.
    // Invariants: 1 public credit === 1_000_000n microcredits; wallet accountingUnitVersion is never downgraded on top-up.
    return this.append(repos, {
      userId: input.userId,
      walletId: input.walletId,
      deltaCredits: input.creditUnits,
      deltaMicrocredits: input.creditUnits * MICROCREDITS_PER_CREDIT,
      idempotencyKey: `billing-order:${input.orderId}:credit`,
      source: CREDIT_LEDGER_SOURCES.BILLING_ORDER_CREDIT,
      ledgerSource: CREDIT_LEDGER_SOURCES.BILLING_ORDER_CREDIT,
      referenceId: input.orderId,
      billingOrderId: input.orderId,
    });
  }
  /**
   * Business purpose: Return a wallet projection for support and payment checks.
   * Business rules:
   * - Only this user's ledger contributes; allocations no longer reduce availability.
   * Execution flow: 1. Serialize by user. 2. Find the wallet. 3. Calculate its ledger projection.
   * Failure cases:
   * - Missing wallet or ledger read failures propagate without writes.
   * Side effects:
   * - Read-only access inside a user transaction; no ledger credit or refund.
   */
  rebuildProjection(userId: string) {
    return this.transactions.runForUser(userId, async ({ wallet, ledger }) => {
      const w = await wallet.findForUser(userId);
      if (!w) throw new OwnershipMismatchError("Wallet does not exist");
      return this.projection(ledger, w.id, w.accountingUnitVersion ?? 1);
    });
  }
  /**
   * Business purpose: Validate wallet ownership and idempotency, append a ledger entry, and
   *   atomically update the wallet projection (including shadow microcredit balance and
   *   accounting unit version when present).
   *
   * Business rules:
   * - Reject operations targeting a wallet not owned by `i.userId`.
   * - Idempotent replays must match `userId`, `walletId`, `deltaCredits`, `source`,
   *   `referenceId`, `billingOrderId`, and supplied `deltaMicrocredits`/`ledgerSource`.
   * - Legacy `availableBalance + deltaCredits` must not drop below `0n`.
   * - When `i.accountingUnitVersion` is omitted on a microcredit-aware append, preserve the
   *   target wallet's `accountingUnitVersion` (defaulting to `1` if unset).
   *
   * Execution flow:
   * 1. Verify wallet ownership and check for an existing entry by `idempotencyKey`.
   * 2. Resolve effective `accountingUnitVersion` from `i.accountingUnitVersion ?? w.accountingUnitVersion ?? 1`.
   * 3. Enforce available balance sufficiency, append the ledger entry, and recompute projections.
   * 4. Update wallet projection (and `balanceMicrocredits`/`accountingUnitVersion` when `deltaMicrocredits` is set) via CAS.
   *
   * Failure cases:
   * - Throws OwnershipMismatchError, BillingIdempotencyConflictError, InsufficientCreditError, or
   *   BillingConcurrencyError without leaving partial writes.
   *
   * Side effects:
   * - Inserts one `CreditLedgerEntry` and updates `BillingWallet` projection via `compareAndSetProjection`.
   */
  private async append(
    r: Pick<BillingTransactionRepositories, "wallet" | "ledger">,
    i: {
      userId: string;
      walletId: string;
      deltaCredits: bigint;
      deltaMicrocredits?: bigint;
      accountingUnitVersion?: number;
      idempotencyKey: string;
      source: string;
      ledgerSource?: CreditLedgerSource;
      referenceId?: string;
      billingOrderId?: string;
    },
  ) {
    const w = await r.wallet.findForUser(i.userId);
    if (!w || w.id !== i.walletId)
      throw new OwnershipMismatchError("Wallet does not belong to user");
    const old = await r.ledger.findByIdempotencyKey(i.idempotencyKey);
    if (old) {
      // Why: Enforce conflict detection on both legacy credit fields and WP8 shadow microcredit
      // fields so conflicting top-up replays never silently reuse an earlier ledger entry.
      if (
        old.userId !== i.userId ||
        old.walletId !== i.walletId ||
        old.deltaCredits !== i.deltaCredits ||
        old.source !== i.source ||
        old.referenceId !== (i.referenceId ?? null) ||
        old.billingOrderId !== (i.billingOrderId ?? null) ||
        (i.deltaMicrocredits !== undefined &&
          (old.deltaMicrocredits ?? null) !== i.deltaMicrocredits) ||
        (i.ledgerSource !== undefined &&
          (old.ledgerSource ?? null) !== i.ledgerSource)
      )
        throw new BillingIdempotencyConflictError("Ledger replay differs");
      return old;
    }
    const before = await this.projection(
      r.ledger,
      i.walletId,
      w.accountingUnitVersion ?? 1,
    );
    if (before.availableBalance + i.deltaCredits < 0n)
      throw new InsufficientCreditError("Insufficient available credits");
    // Why: Microcredit-aware writes (such as order top-ups) must preserve a cutover wallet's
    // accountingUnitVersion=2 rather than falling back to 1 and silently downgrading the wallet.
    // How: Prefer explicit caller version, then the locked wallet's current version, then 1;
    // stamp it on both the ledger entry (when microcredit/version fields are used) and wallet CAS.
    // Invariants: Legacy callers without deltaMicrocredits/accountingUnitVersion remain untouched.
    const resolvedAccountingUnitVersion =
      i.accountingUnitVersion ?? w.accountingUnitVersion ?? 1;
    const shouldStampAccountingUnitVersion =
      i.deltaMicrocredits !== undefined ||
      i.accountingUnitVersion !== undefined;
    const e = await r.ledger.append(
      shouldStampAccountingUnitVersion
        ? { ...i, accountingUnitVersion: resolvedAccountingUnitVersion }
        : i,
    );
    const after = await this.projection(
      r.ledger,
      i.walletId,
      resolvedAccountingUnitVersion,
    );
    const balanceMicrocredits =
      i.deltaMicrocredits !== undefined
        ? this.calculateMicrocreditBalance(
            await r.ledger.listForWallet(i.walletId),
          )
        : undefined;
    if (
      !(await r.wallet.compareAndSetProjection({
        walletId: i.walletId,
        expectedVersion: w.version,
        availableCredits: after.availableBalance,
        reservedCredits: after.reservedBalance,
        ...(balanceMicrocredits !== undefined
          ? {
              balanceMicrocredits,
              accountingUnitVersion: resolvedAccountingUnitVersion,
            }
          : {}),
      }))
    )
      throw new BillingConcurrencyError("Wallet projection changed");
    return e;
  }
  /**
   * Business purpose: Sum signed microcredit deltas across a wallet's ledger entries to
   *   derive the authoritative shadow `balanceMicrocredits` projection.
   *
   * Business rules:
   * - Historical entries with `deltaMicrocredits` omitted or `null` contribute `0n`.
   * - Arithmetic is exact signed BigInt addition without overflow or rounding.
   *
   * Execution flow:
   * 1. Fold all ledger entries starting from `0n` adding `entry.deltaMicrocredits ?? 0n`.
   * 2. Return the resulting signed BigInt microcredit balance.
   *
   * Failure cases:
   * - Pure reduction over array entries; no thrown domain errors.
   *
   * Side effects:
   * - Pure/read-only calculation; performs no database queries or mutations.
   */
  private calculateMicrocreditBalance(entries: LedgerRecord[]): bigint {
    let total = 0n;
    for (const entry of entries) {
      // Why: For historical pre-microcredit rows where deltaMicrocredits is null, derive from deltaCredits * 1,000,000
      // so microcredit balance remains in exact parity before and after backfill.
      // How: Fall back to entry.deltaCredits * MICROCREDITS_PER_CREDIT when deltaMicrocredits is null/undefined.
      // Invariants: 1 credit = 1_000_000 microcredits.
      const microcredits =
        entry.deltaMicrocredits ?? entry.deltaCredits * MICROCREDITS_PER_CREDIT;
      total += microcredits;
    }
    return total;
  }
  /**
   * Business purpose: Rebuild the shared-wallet projection from its ledger.
   * Business rules:
   * - Assessment allocations no longer withhold credit; reserved balance is zero.
   * - Version-2 wallets use the signed microcredit ledger, including fractional usage debits.
   * Execution flow: 1. Read this wallet's entries. 2. Sum ledger deltas. 3. Return its projection.
   * Failure cases:
   * - Ledger read errors propagate; no synthetic balance is returned.
   * Side effects:
   * - Read-only ledger access; no wallet mutation.
   */
  private async projection(
    ledger: BillingTransactionRepositories["ledger"],
    walletId: string,
    accountingUnitVersion: number,
  ) {
    // The prerequisite migration returns old holds and archives reservation history.
    const entries = await ledger.listForWallet(walletId);
    if (accountingUnitVersion === 2) {
      // Microcredit-only model debits must survive later top-ups. Legacy whole
      // credits omit fractional usage; available credit is clamped while debt stays signed.
      const ledgerBalance =
        this.calculateMicrocreditBalance(entries) / MICROCREDITS_PER_CREDIT;
      return {
        ledgerBalance,
        reservedBalance: 0n,
        availableBalance: ledgerBalance > 0n ? ledgerBalance : 0n,
      };
    }
    return calculateBillingProjection(
      entries.map((entry) => entry.deltaCredits),
    );
  }
}
