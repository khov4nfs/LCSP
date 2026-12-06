import { Inject } from "@nestjs/common";
import { QueryHandler } from "@nestjs/cqrs";
import type { IQueryHandler } from "@nestjs/cqrs";
import type { BillingWalletView } from "@lcsp/contracts/billing";
import {
  BILLING_TRANSACTION_PORT,
  type BillingTransactionPort,
} from "../../../domain/repositories/billing-transaction.port.js";
import { walletHasSpendableBalance } from "../../../../../platform/billing/spendable-balance.js";
import { GetBillingWalletQuery } from "./get-billing-wallet.query.js";

@QueryHandler(GetBillingWalletQuery)
export class GetBillingWalletHandler implements IQueryHandler<GetBillingWalletQuery> {
  constructor(
    @Inject(BILLING_TRANSACTION_PORT)
    private readonly transactions: BillingTransactionPort,
  ) {}

  /**
   * Business purpose: Load the owner-scoped billing wallet summary and spendable-balance readiness for UI admission checks.
   *
   * Business rules:
   * - Scoped strictly to `query.userId`; creates the user's wallet row lazily inside the transaction if absent.
   * - Exposes `hasSpendableBalance` using v2 microcredits or v1 available credits without altering integer credit totals.
   *
   * Execution flow:
   * 1. Execute an owner-scoped transaction to fetch or initialize the user's `BillingWallet`.
   * 2. Map balance totals and `hasSpendableBalance` into `BillingWalletView`.
   *
   * Failure cases:
   * - Propagates database transaction or storage errors to the query caller.
   *
   * Side effects:
   * - May initialize an empty `BillingWallet` row for first-time users; performs no balance debits or holds.
   */
  execute(query: GetBillingWalletQuery) {
    return this.transactions.runForUser(query.userId, async (r) => {
      const wallet = await r.wallet.getOrCreateForUser(query.userId);
      return {
        walletId: wallet.id,
        availableCredits: wallet.availableCredits.toString(),
        reservedCredits: wallet.reservedCredits.toString(),
        totalCredits: (
          wallet.availableCredits + wallet.reservedCredits
        ).toString(),
        version: wallet.version,
        // Expose fractional v2 solvency cleanly without altering integer credit display fields.
        hasSpendableBalance: walletHasSpendableBalance(wallet),
      } satisfies BillingWalletView;
    });
  }
}
