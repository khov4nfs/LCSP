import type { BillingOrderView } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";

// Both layouts use the same server orders, formatting, and resume action.
export type TransactionHistoryEntriesProps = {
  locale: Locale;
  orders: BillingOrderView[];
  formatAmount: (value: string) => string;
  formatDate: (value: string) => string;
  onOpenOrder: (orderId: string) => void;
};

export type TransactionHistoryProps = TransactionHistoryEntriesProps & {
  page: number;
  pageSize: number;
  totalCount: number;
  isFetching: boolean;
  previousLabel: string;
  nextLabel: string;
  onPageChange: (page: number) => void;
};

export type BillingHistoryOrderActionProps = Pick<
  TransactionHistoryEntriesProps,
  "locale" | "onOpenOrder"
> & {
  order: BillingOrderView;
};
