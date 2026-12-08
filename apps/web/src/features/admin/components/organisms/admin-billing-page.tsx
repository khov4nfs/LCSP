"use client";
import { useState } from "react";
import { DownloadIcon, FilterIcon, RotateCwIcon, XIcon } from "lucide-react";
import {
  BILLING_ADMIN_GATEWAYS,
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ORDER_STATUSES,
  type BillingAdminPaymentRow,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { Button } from "@/components/ui/button";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Spinner } from "@/components/ui/spinner";
import { LoadingText } from "@/components/atoms/loading-text";
import { resolveAppMessage, formatAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { useAdminBillingQuery } from "@/lib/api/admin-billing-queries";
import { fetchAdminBillingExport } from "@/lib/api/admin-billing-client";
import {
  BILLING_ADMIN_PAGE_SIZE,
  BILLING_ADMIN_PERIOD_OPTIONS,
  BILLING_ADMIN_STATUS_LABEL_KEYS,
  BILLING_ADMIN_VIEWS,
} from "../../config/billing-admin.config";
import { useAdminBillingNavigation } from "../../hooks/use-admin-billing-navigation";
import { billingPaymentSuccessRate } from "../../utils/admin-billing-presentation";
import { formatAdminMoneyVnd } from "../../utils/admin-number-format";
import { escapeBillingCsvValue } from "../../utils/admin-billing-navigation";
import { AdminBillingFilterSelect } from "../molecules/admin-billing-filter-select";
import { AdminBillingMetricCard } from "../molecules/admin-billing-metric-card";
import { AdminBillingTrendCard } from "../molecules/admin-billing-trend-card";
import { AdminPagination } from "../molecules/admin-pagination";
import { AdminPaymentTable } from "./admin-payment-table";
import { PaymentInvestigationDialog } from "./payment-investigation-dialog";
import { AdminBillingFiltersDialog } from "./admin-billing-filters-dialog";

/**
 * Business purpose: Provide a compact Admin overview and a separate searchable transaction workbench.
 * Business rules:
 * - Restore validated URL state before querying; filters/search/pagination are server-owned and preserved on navigation.
 * - Summary metrics follow the report period; list filters affect only transactions and the complete export.
 * Execution flow:
 * 1. Restore report navigation and load the authorized dashboard.
 * 2. Show overview or paginated payments, stage filters in a modal, and open read-only payment details.
 * Failure cases:
 * - Query/export failures show localized feedback without invented totals or financial changes.
 * Side effects:
 * - Read-only API requests, browser history and inert CSV download only; no wallet mutations.
 */
export function AdminBillingPage() {
  const { selection, navigate, ready } = useAdminBillingNavigation();
  const { period, status, gateway, search, page, view } = selection;
  const [selectedPayment, setSelectedPayment] =
    useState<BillingAdminPaymentRow | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);
  const { data, isLoading, isError, isFetching, refetch } =
    useAdminBillingQuery(
      {
        period,
        status,
        gateway,
        search,
        page,
        pageSize: BILLING_ADMIN_PAGE_SIZE,
      },
      ready,
    );
  const dashboard = isError ? undefined : data;
  const message = (key: string) => resolveAppMessage(key as MessageKey);
  const formatVnd = (amount: string | undefined) =>
    // Why: Admin monetary amounts display 2 fractional digits consistently across Billing views.
    formatAdminMoneyVnd(amount, getAppLocaleSnapshot());
  const filtered =
    status !== BILLING_ADMIN_PAYMENT_FILTERS.all ||
    gateway !== BILLING_ADMIN_GATEWAYS.all ||
    Boolean(search);
  /**
   * Business purpose: Open the exact unresolved payment population represented by the overview KPI.
   * Business rules:
   * - Clear account/gateway filters, preserve the period, and reset pagination to match the global KPI scope.
   * Execution flow:
   * 1. Navigate to Transactions with the canonical attention group and empty search.
   * Failure cases:
   * - Backend query errors keep their retry UI; no payments are changed.
   * Side effects:
   * - URL/history and read-only query changes.
   */
  function showAttentionPayments() {
    navigate({
      view: BILLING_ADMIN_VIEWS.transactions,
      status: BILLING_ADMIN_PAYMENT_FILTERS.needsAttention,
      gateway: BILLING_ADMIN_GATEWAYS.all,
      search: "",
      page: 1,
    });
  }
  /**
   * Business purpose: Download the complete filtered payment report as spreadsheet-safe text.
   * Business rules:
   * - Reuse the applied period, search and filters; financial amounts remain exact integer strings.
   * Execution flow:
   * 1. Load authorized export rows and serialize quoted, formula-neutralized cells.
   * 2. Start a CSV download and release its object URL.
   * Failure cases:
   * - Failed requests display localized feedback and always clear the exporting state.
   * Side effects:
   * - Read-only API request and client download; no payment or wallet mutation.
   */
  async function exportReport() {
    setIsExporting(true);
    setExportFailed(false);
    try {
      const report = await fetchAdminBillingExport({
        period,
        status,
        gateway,
        search,
      });
      const rows = report.items;

      const columns = [
        message("pages.admin.billing.columns.order"),
        message("pages.admin.billing.columns.customer"),
        message("pages.admin.billing.columns.amount"),
        message("pages.admin.billing.columns.credits"),
        message("pages.admin.billing.columns.gateway"),
        message("pages.admin.billing.columns.webhook"),
        message("pages.admin.billing.columns.status"),
        message("pages.admin.billing.columns.receivedUtc"),
      ];
      const csvRows = rows.map((item) => [
        item.order?.paymentCode ?? item.providerTransactionId,
        // Preserve the same account identity in exports without dropping its email.
        item.account?.displayName?.trim()
          ? `${item.account.displayName.trim()} · ${item.account.email}`
          : (item.account?.email ?? ""),
        item.amountVnd,
        item.order?.creditUnits ?? "",
        item.provider,
        item.reconciliationStatus,
        item.order?.status ?? "",
        item.receivedAt,
      ]);
      const csv = [columns, ...csvRows]
        .map((row) => row.map(escapeBillingCsvValue).join(","))
        .join("\r\n");
      const url = URL.createObjectURL(
        new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" }),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `billing-report-${period.toLowerCase()}.csv`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setExportFailed(true);
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div
      className="space-y-6"
      data-testid="admin-billing-page"
      data-figma-node="1320:2"
    >
      <header>
        <h1 className="text-3xl font-semibold tracking-tight">
          {message("pages.admin.billing.title")}
        </h1>
      </header>
      {/* Keep all report controls together; the title no longer reserves a separate reload row. */}
      <div className="flex flex-wrap items-center gap-3">
        <AdminBillingFilterSelect
          id="billing-period"
          className="w-44 data-[size=default]:h-10"
          ariaLabel={message("pages.admin.billing.periodAria")}
          value={period}
          options={BILLING_ADMIN_PERIOD_OPTIONS.map((option) => ({
            value: option.value,
            label: message(option.labelKey),
          }))}
          onValueChange={(next) => navigate({ period: next, page: 1 })}
        />
        {dashboard?.periodFrom && dashboard.periodTo ? (
          <span className="order-last w-full text-sm tabular-nums text-muted-foreground sm:order-none sm:w-auto">
            {dashboard.periodFrom.slice(0, 10)} —{" "}
            {dashboard.periodTo.slice(0, 10)} · UTC
          </span>
        ) : null}
        <Button
          className="ml-auto"
          variant="outline"
          disabled={!ready || isFetching}
          onClick={() => void refetch()}
        >
          <RotateCwIcon
            className={isFetching ? "size-4 animate-spin" : "size-4"}
            aria-hidden="true"
          />
          {message("pages.admin.billing.reload")}
        </Button>
      </div>
      {isError ? (
        <Alert variant="destructive">
          <AlertTitle>{message("pages.admin.billing.errorTitle")}</AlertTitle>
          <AlertDescription>
            {message("pages.admin.billing.errorDescription")}
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {message("pages.admin.billing.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      <Tabs
        value={view}
        onValueChange={(next) => navigate({ view: next as typeof view })}
      >
        <TabsList>
          <TabsTrigger value={BILLING_ADMIN_VIEWS.overview}>
            {message("pages.admin.billing.overviewTab")}
          </TabsTrigger>
          <TabsTrigger value={BILLING_ADMIN_VIEWS.transactions}>
            {message("pages.admin.billing.transactionsTab")}
          </TabsTrigger>
        </TabsList>
        <TabsContent
          value={BILLING_ADMIN_VIEWS.overview}
          className="space-y-5 pt-4"
        >
          <div className="grid items-stretch gap-4 lg:grid-cols-3">
            <AdminBillingMetricCard
              label={message("pages.admin.billing.metrics.settledTopUps")}
              value={
                dashboard
                  ? formatVnd(dashboard.summary.settledTopUpVnd)
                  : undefined
              }
              subtitle={message("pages.admin.billing.metrics.topUpSubtitle")}
              isLoading={isLoading}
            />
            {/* A native button avoids ghost-button opacity flattening the nested KPI on hover. */}
            <button
              type="button"
              className="group h-full w-full cursor-pointer rounded-xl text-left outline-none transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
              aria-label={message("pages.admin.billing.viewAttention")}
              disabled={!dashboard || isLoading}
              onClick={showAttentionPayments}
            >
              <AdminBillingMetricCard
                className={
                  dashboard && dashboard.summary.pendingReconciliationCount > 0
                    ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 [&_span]:text-inherit"
                    : "group-hover:border-primary/40"
                }
                label={message(
                  "pages.admin.billing.metrics.pendingReconciliation",
                )}
                value={dashboard?.summary.pendingReconciliationCount}
                subtitle={formatAppMessage(
                  "pages.admin.billing.metrics.pendingAmount",
                  {
                    amount: formatVnd(
                      dashboard?.summary.pendingReconciliationAmountVnd,
                    ),
                  },
                )}
                isLoading={isLoading}
              />
            </button>
            <AdminBillingMetricCard
              label={message("pages.admin.billing.metrics.successRate")}
              explanation={message(
                "pages.admin.billing.metrics.successExplanation",
              )}
              value={
                dashboard
                  ? billingPaymentSuccessRate(
                      dashboard.summary.successfulPaymentCount,
                      dashboard.summary.processedPaymentCount,
                    )
                  : undefined
              }
              subtitle={
                dashboard?.summary.processedPaymentCount === undefined ||
                dashboard.summary.successfulPaymentCount === undefined
                  ? message("pages.admin.billing.metrics.successUnknown")
                  : dashboard.summary.processedPaymentCount === 0
                    ? message("pages.admin.billing.metrics.successEmpty")
                    : formatAppMessage(
                        "pages.admin.billing.metrics.successCohort",
                        {
                          successful: new Intl.NumberFormat(
                            getAppLocaleSnapshot(),
                          ).format(dashboard.summary.successfulPaymentCount),
                          processed: new Intl.NumberFormat(
                            getAppLocaleSnapshot(),
                          ).format(dashboard.summary.processedPaymentCount),
                        },
                      )
              }
              isLoading={isLoading}
            />
          </div>
          {dashboard ? (
            <AdminBillingTrendCard
              trend={dashboard.summary.settledTopUpTrend}
            />
          ) : null}
        </TabsContent>
        <TabsContent
          value={BILLING_ADMIN_VIEWS.transactions}
          className="space-y-4 pt-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">
              {dashboard
                ? formatAppMessage("pages.admin.billing.results", {
                    count: new Intl.NumberFormat(getAppLocaleSnapshot()).format(
                      dashboard.totalCount,
                    ),
                  })
                : "—"}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => setFiltersOpen(true)}>
                <FilterIcon className="size-4" aria-hidden="true" />
                {message("pages.admin.billing.filtersButton")}
                {filtered ? (
                  <span className="size-1.5 rounded-full bg-primary" />
                ) : null}
              </Button>
              {filtered ? (
                <Button
                  variant="ghost"
                  onClick={() =>
                    navigate({
                      status: BILLING_ADMIN_PAYMENT_FILTERS.all,
                      gateway: BILLING_ADMIN_GATEWAYS.all,
                      search: "",
                      page: 1,
                    })
                  }
                >
                  <XIcon className="size-4" aria-hidden="true" />
                  {message("pages.admin.billing.clearFilters")}
                </Button>
              ) : null}
              <Button
                disabled={!dashboard || isError || isLoading || isExporting}
                onClick={() => void exportReport()}
              >
                {isExporting ? (
                  <Spinner aria-hidden="true" />
                ) : (
                  <DownloadIcon className="size-4" aria-hidden="true" />
                )}
                {message(
                  isExporting
                    ? "pages.admin.billing.exporting"
                    : "pages.admin.billing.exportReport",
                )}
              </Button>
            </div>
          </div>
          {search ? (
            <p className="text-sm text-muted-foreground">
              {formatAppMessage("pages.admin.billing.activeSearch", { search })}
            </p>
          ) : null}
          {exportFailed ? (
            <p role="alert" className="text-sm text-destructive">
              {message("pages.admin.billing.exportError")}
            </p>
          ) : null}
          {isLoading ? (
            <div role="status">
              <LoadingText text={message("pages.admin.billing.loading")} />
            </div>
          ) : null}
          {!isLoading && dashboard?.items.length === 0 ? (
            <div
              className="rounded-xl border bg-card p-8 text-center"
              data-testid="admin-billing-empty"
            >
              <h2 className="font-medium">
                {message("pages.admin.billing.emptyTitle")}
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {message("pages.admin.billing.emptyDescription")}
              </p>
            </div>
          ) : null}
          {dashboard && dashboard.items.length > 0 ? (
            <section className="overflow-hidden rounded-xl border bg-card">
              <AdminPaymentTable
                items={dashboard.items}
                tableAriaLabel={message("pages.admin.billing.tableAria")}
                columns={{
                  order: message("pages.admin.billing.columns.order"),
                  customer: message("pages.admin.billing.columns.customer"),
                  amount: message("pages.admin.billing.columns.amount"),
                  credits: message("pages.admin.billing.columns.credits"),
                  gateway: message("pages.admin.billing.columns.gateway"),
                  webhook: message("pages.admin.billing.columns.webhook"),
                  status: message("pages.admin.billing.columns.status"),
                  action: message("pages.admin.billing.columns.action"),
                }}
                unknownOrderLabel={message("pages.admin.billing.unknownOrder")}
                unknownAccountLabel={message(
                  "pages.admin.billing.unknownAccount",
                )}
                sepayNameLabel={message(
                  "pages.admin.billing.gateways.sepayName",
                )}
                viewActionLabel={message("pages.admin.billing.actions.view")}
                reviewActionLabel={message(
                  "pages.admin.billing.actions.review",
                )}
                formatVnd={formatVnd}
                getWebhookStatusLabel={(item) =>
                  webhookStatusLabel(item, message)
                }
                getOrderStatusLabel={(item) => orderStatusLabel(item, message)}
                onSelectPayment={setSelectedPayment}
              />
            </section>
          ) : null}
          {dashboard ? (
            <AdminPagination
              page={dashboard.page}
              totalPages={Math.max(
                1,
                Math.ceil(dashboard.totalCount / dashboard.pageSize),
              )}
              disabled={isFetching}
              onPageChange={(next) => navigate({ page: next })}
            />
          ) : null}
        </TabsContent>
      </Tabs>
      <AdminBillingFiltersDialog
        open={filtersOpen}
        values={selection}
        onClose={() => setFiltersOpen(false)}
        onApply={(values) => {
          navigate({ ...values, page: 1 });
          setFiltersOpen(false);
        }}
      />
      <PaymentInvestigationDialog
        payment={selectedPayment}
        closeLabel={message("pages.admin.billing.actions.close")}
        description={message("pages.admin.billing.tableAria")}
        labels={{
          customer: message("pages.admin.billing.columns.customer"),
          amount: message("pages.admin.billing.columns.amount"),
          credits: message("pages.admin.billing.columns.credits"),
          webhook: message("pages.admin.billing.columns.webhook"),
          status: message("pages.admin.billing.columns.status"),
          gateway: message("pages.admin.billing.columns.gateway"),
        }}
        unknownAccountLabel={message("pages.admin.billing.unknownAccount")}
        sepayNameLabel={message("pages.admin.billing.gateways.sepayName")}
        formatVnd={formatVnd}
        getWebhookStatusLabel={(item) => webhookStatusLabel(item, message)}
        getOrderStatusLabel={(item) => orderStatusLabel(item, message)}
        onClose={() => setSelectedPayment(null)}
      />
    </div>
  );
}

/**
 * Business purpose: Show the exact recorded reconciliation state for a received payment.
 * Business rules:
 * - Distinct unmatched, amount-mismatch and review states must retain their own translated labels.
 * Execution flow:
 * 1. Resolve the canonical reconciliation status through the shared label mapping.
 * Failure cases:
 * - API validation rejects unsupported statuses before this presentation mapping.
 * Side effects:
 * - Read-only message mapping; no payment or wallet changes.
 */
function webhookStatusLabel(
  item: BillingAdminPaymentRow,
  message: (key: string) => string,
) {
  // Preserve the exact reconciliation reason instead of flattening mismatches into Pending.

  return message(BILLING_ADMIN_STATUS_LABEL_KEYS[item.reconciliationStatus]);
}

/**
 * Business purpose: Distinguish order fulfillment from the separate payment reconciliation result.
 * Business rules:
 * - Only CREDITED means credits were posted; duplicate evidence must not rewrite the order status.
 * Execution flow:
 * 1. Map the recorded order status to its translated label.
 * Failure cases:
 * - A missing linked order displays a dash instead of inventing a pending state.
 * Side effects:
 * - Read-only message mapping; no payment or wallet changes.
 */
function orderStatusLabel(
  item: BillingAdminPaymentRow,
  message: (key: string) => string,
) {
  switch (item.order?.status) {
    case BILLING_ORDER_STATUSES.CREDITED:
      return message("pages.admin.billing.orderStatus.credited");
    case BILLING_ORDER_STATUSES.PENDING_PAYMENT:
    case BILLING_ORDER_STATUSES.PENDING_RECONCILIATION:
      return message("pages.admin.billing.orderStatus.awaiting");
    case BILLING_ORDER_STATUSES.EXPIRED:
      return message("pages.admin.billing.orderStatus.expired");
    case BILLING_ORDER_STATUSES.CANCELLED:
      return message("pages.admin.billing.orderStatus.cancelled");
    default:
      return "—";
  }
}
