import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  BILLING_ORDER_STATUSES,
  BILLING_PAYMENT_PROVIDERS,
  type BillingOrderView,
} from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";

const EN_LOCALE: Locale = "en";
const VI_LOCALE: Locale = "vi";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

for (const key of [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "HTMLButtonElement",
  "Node",
  "Event",
  "MouseEvent",
  "MutationObserver",
] as const) {
  Object.defineProperty(globalThis, key, {
    configurable: true,
    value: key === "window" ? dom.window : dom.window[key],
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

const { WalletBalanceCard } =
  await import("../src/features/billing/components/molecules/wallet-balance-card.tsx");
const { PaymentStatusBadge } =
  await import("../src/features/billing/components/molecules/payment-status-badge.tsx");
const { TopUpEstimate } =
  await import("../src/features/billing/components/molecules/top-up-estimate.tsx");
const { PaymentOrderCard } =
  await import("../src/features/billing/components/organisms/payment-order-card.tsx");
const { TransactionHistory } =
  await import("../src/features/billing/components/organisms/transaction-history.tsx");
const { CustomerUsageSummary } =
  await import("../src/features/billing/components/molecules/customer-usage-summary.tsx");
const { billingTopUpSchema } =
  await import("../src/features/billing/schemas/billing-top-up.schema.ts");

function makeOrder(
  id: string,
  status: BillingOrderView["status"],
): BillingOrderView {
  return {
    id,
    amountVnd: "1000000",
    creditUnits: "1000000",
    paymentCode: `LCSP-${id.toUpperCase()}`,
    status,
    expiresAt: "2026-11-25T00:00:00.000Z",
    creditedAt:
      status === BILLING_ORDER_STATUSES.CREDITED
        ? "2026-11-24T01:00:00.000Z"
        : null,
    createdAt: "2026-11-24T00:00:00.000Z",
    updatedAt: "2026-11-24T00:00:00.000Z",
    paymentInstructions: {
      provider: BILLING_PAYMENT_PROVIDERS.sepay,
      currency: "VND",
      paymentCode: `LCSP-${id.toUpperCase()}`,
      amountVnd: "1000000",
      bankName: "Vietcombank",
      bankAccountNumber: "0123456789",
      accountHolder: "LCSP PLATFORM",
      transferContent: `LCSP-${id.toUpperCase()}`,
      qrCodeUrl: "",
    },
  };
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

function renderNode(node: ReturnType<typeof createElement>) {
  activeContainer = document.createElement("div");
  document.body.appendChild(activeContainer);
  activeRoot = createRoot(activeContainer);
  act(() => {
    activeRoot!.render(node);
  });
  return activeContainer;
}

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
  }
  activeContainer?.remove();
  activeContainer = null;
});

describe("Billing and Usage UI components (Frames 32-33)", () => {
  it("validates VND top-up amounts with billingTopUpSchema", () => {
    assert.equal(
      billingTopUpSchema.safeParse({ amountVnd: "10000" }).success,
      true,
    );
    assert.equal(
      billingTopUpSchema.safeParse({ amountVnd: "1000000" }).success,
      true,
    );
    assert.equal(
      billingTopUpSchema.safeParse({ amountVnd: "9999" }).success,
      false,
    );
    assert.equal(
      billingTopUpSchema.safeParse({ amountVnd: "abc" }).success,
      false,
    );
    assert.equal(
      billingTopUpSchema.safeParse({ amountVnd: "" }).success,
      false,
    );
  });

  it("renders one visible wallet balance with reserved funds in EN and VI", () => {
    const enEl = renderNode(
      createElement(WalletBalanceCard, {
        locale: EN_LOCALE,
        formattedAvailableBalance: "15,000,000",
        formattedReservedBalance: "0",
      }),
    );
    assert.doesNotMatch(enEl.textContent ?? "", /VND|₫/);
    assert.match(enEl.textContent ?? "", /15,000,000/);
    assert.match(enEl.textContent ?? "", /Reserved credits: 0/);
    assert.equal(
      enEl.querySelector('[aria-labelledby="billing-balance-heading"] p')
        ?.textContent,
      "15,000,000",
    );
    // Do not mirror the same total in a second metric hidden from sight.
    assert.equal((enEl.textContent?.match(/15,000,000/g) ?? []).length, 1);

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const viEl = renderNode(
      createElement(WalletBalanceCard, {
        locale: VI_LOCALE,
        formattedAvailableBalance: "15.000.000",
        formattedReservedBalance: "0",
      }),
    );
    assert.match(viEl.textContent ?? "", /15\.000\.000/);
  });

  it("renders PaymentStatusBadge with semantic status tokens for pending, credited, and expired", () => {
    const pendingEl = renderNode(
      createElement(PaymentStatusBadge, {
        locale: EN_LOCALE,
        status: BILLING_ORDER_STATUSES.PENDING_PAYMENT,
        showDot: true,
      }),
    );
    assert.match(pendingEl.textContent ?? "", /Pending/);
    assert.ok(pendingEl.querySelector(".bg-status-warning-bg"));

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const creditedEl = renderNode(
      createElement(PaymentStatusBadge, {
        locale: EN_LOCALE,
        status: BILLING_ORDER_STATUSES.CREDITED,
      }),
    );
    assert.match(creditedEl.textContent ?? "", /Credited/);
    assert.ok(creditedEl.querySelector(".bg-status-success-bg"));

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    const expiredEl = renderNode(
      createElement(PaymentStatusBadge, {
        locale: EN_LOCALE,
        status: BILLING_ORDER_STATUSES.EXPIRED,
      }),
    );
    assert.match(expiredEl.textContent ?? "", /Failed/);
    assert.ok(expiredEl.querySelector(".bg-status-danger-bg"));
  });

  it("renders TopUpEstimate with authoritative quote and credit units", () => {
    const el = renderNode(
      createElement(TopUpEstimate, {
        locale: EN_LOCALE,
        query: {
          data: {
            currency: "VND",
            amountVnd: "1000000",
            creditUnits: "1000000",
            expiresInHours: 24,
          },
          isFetching: false,
          isError: false,
        } as Parameters<typeof TopUpEstimate>[0]["query"],
        formatVnd: (v) => `${v} VND`,
        formatCredits: (v) => v,
      }),
    );

    assert.match(el.textContent ?? "", /Estimated top-up/);
    assert.match(el.textContent ?? "", /1000000 VND/);
    assert.match(el.textContent ?? "", /Credits received1000000/);
  });

  it("renders PaymentOrderCard and invokes copy and status refresh callbacks", () => {
    let copied = 0;
    let refreshed = 0;
    const order = makeOrder("2401", BILLING_ORDER_STATUSES.PENDING_PAYMENT);
    // Exercise the API-provided image without replacing the existing transfer actions.
    order.paymentInstructions.qrCodeUrl =
      "https://payments.test/qr?amount=1000000&content=LCSP-2401";
    const el = renderNode(
      createElement(PaymentOrderCard, {
        locale: EN_LOCALE,
        order,
        copied: false,
        formattedAmount: "1,000,000 VND",
        formattedExpiresAt: "Nov 25, 2026",
        onCopy: () => {
          copied += 1;
        },
        onRefreshStatus: () => {
          refreshed += 1;
        },
      }),
    );

    assert.match(el.textContent ?? "", /LCSP-2401/);
    assert.match(el.textContent ?? "", /1,000,000 VND/);
    assert.match(el.textContent ?? "", /Vietcombank/);
    assert.match(el.textContent ?? "", /0123456789/);
    const qr = el.querySelector('img[alt="Bank transfer QR code"]');
    assert.equal(qr?.getAttribute("src"), order.paymentInstructions.qrCodeUrl);
    const buttons = [...el.querySelectorAll("button")];
    const copyBtn = buttons.find((b) =>
      b.textContent?.includes("Copy reference"),
    );
    const refreshBtn = buttons.find((b) =>
      b.textContent?.includes("Check payment status"),
    );
    assert.ok(copyBtn);
    assert.ok(refreshBtn);

    act(() => {
      copyBtn.click();
      refreshBtn.click();
    });
    assert.equal(copied, 1);
    assert.equal(refreshed, 1);

    // A failed provider request leaves the account details and copy action usable.
    act(() => qr?.dispatchEvent(new dom.window.Event("error")));
    assert.match(
      el.querySelector('[role="status"]')?.textContent ?? "",
      /Could not load the QR code/,
    );
    assert.equal(el.querySelector('img[alt="Bank transfer QR code"]'), null);
    assert.match(el.textContent ?? "", /0123456789/);
    assert.ok(copyBtn.isConnected);
  });

  it("does not show a QR for an unconfigured or non-payable order", () => {
    const pending = makeOrder(
      "pending",
      BILLING_ORDER_STATUSES.PENDING_PAYMENT,
    );
    const reconciliation = makeOrder(
      "review",
      BILLING_ORDER_STATUSES.PENDING_RECONCILIATION,
    );
    const credited = makeOrder("credited", BILLING_ORDER_STATUSES.CREDITED);
    // The API can return a provider URL for any status, including settled orders.
    reconciliation.paymentInstructions.qrCodeUrl =
      "https://payments.test/qr/review";
    credited.paymentInstructions.qrCodeUrl =
      "https://payments.test/qr/credited";
    const el = renderNode(
      createElement(
        "div",
        null,
        [pending, reconciliation, credited].map((order) =>
          createElement(PaymentOrderCard, {
            key: order.id,
            locale: EN_LOCALE,
            order,
            copied: false,
            formattedAmount: "1,000,000 VND",
            onCopy: () => {},
          }),
        ),
      ),
    );

    assert.equal(el.querySelector("img"), null);
    assert.match(el.textContent ?? "", /0123456789/);
  });

  it("renders TransactionHistory empty and populated states with pagination", () => {
    const emptyEl = renderNode(
      createElement(TransactionHistory, {
        locale: EN_LOCALE,
        orders: [],
        page: 1,
        pageSize: 10,
        totalCount: 0,
        isFetching: false,
        previousLabel: "Previous",
        nextLabel: "Next",
        formatAmount: (v) => `${v} VND`,
        formatDate: (v) => v.slice(0, 10),
        onPageChange: () => {},
        onOpenOrder: () => {},
      }),
    );
    assert.equal(emptyEl.querySelectorAll("tbody tr").length, 0);

    act(() => {
      activeRoot!.unmount();
    });
    activeRoot = null;
    activeContainer?.remove();

    let openedId = "";
    const popEl = renderNode(
      createElement(TransactionHistory, {
        locale: EN_LOCALE,
        orders: [
          makeOrder("101", BILLING_ORDER_STATUSES.PENDING_PAYMENT),
          makeOrder("102", BILLING_ORDER_STATUSES.CREDITED),
        ],
        page: 1,
        pageSize: 10,
        totalCount: 2,
        isFetching: false,
        previousLabel: "Previous",
        nextLabel: "Next",
        formatAmount: (v) => `${v} VND`,
        formatDate: (v) => v.slice(0, 10),
        onPageChange: () => {},
        onOpenOrder: (id) => {
          openedId = id;
        },
      }),
    );
    assert.equal(popEl.querySelectorAll("tbody tr").length, 2);
    const firstRowAction =
      popEl.querySelector<HTMLButtonElement>("tbody tr button");
    assert.ok(firstRowAction);
    act(() => {
      firstRowAction.click();
    });
    assert.equal(openedId, "101");
  });

  it("renders customer activity and tokens without USD summary estimates", () => {
    const el = renderNode(
      createElement(CustomerUsageSummary, {
        locale: EN_LOCALE,
        summary: {
          calls: 24,
          successfulResponses: 22,
          failedAttempts: 2,
          unresolvedAttempts: 0,
          usageUnknownInvocations: 0,
          unpricedInvocations: 0,
          incompleteCostInvocations: 0,
          tokens: {
            inputTokens: { known: "120000", unknownInvocations: 0 },
            outputTokens: { known: "36000", unknownInvocations: 0 },
            totalTokens: { known: "156000", unknownInvocations: 0 },
            inputTokensIncludingCache: {
              known: "120000",
              unknownInvocations: 0,
            },
            cachedInputTokens: { known: "0", unknownInvocations: 0 },
            cacheWriteTokens: { known: "0", unknownInvocations: 0 },
            cacheWrite5mTokens: { known: "0", unknownInvocations: 0 },
            cacheWrite1hTokens: { known: "0", unknownInvocations: 0 },
            visibleOutputTokens: { known: "36000", unknownInvocations: 0 },
            reasoningTokens: { known: "0", unknownInvocations: 0 },
          },
          estimatedCostUsd: "1.25",
          knownEstimatedCostUsd: "1.25",
        },
      }),
    );
    // The compact summary retains recorded counts and omits the retired estimate cards.
    assert.equal(
      el.querySelectorAll('[data-component="CustomerUsageSellingPrice"]')
        .length,
      0,
    );
    assert.doesNotMatch(
      el.textContent ?? "",
      /selling estimate|Reference estimate|Known subtotal|Reference cost ×/,
    );
    assert.match(el.textContent ?? "", /24/);
    assert.match(el.textContent ?? "", /156,000/);
  });
});
