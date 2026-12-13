import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  catalogFixtureAdminPrefix,
  handleLegalRuleCatalog,
} from "./legal-rule-catalog-fixture.mjs";

const fixture = JSON.parse(
  await readFile(
    new URL("./billing-release-gate.json", import.meta.url),
    "utf8",
  ),
);

const accounts = new Map();
const ruleSetFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-rule-set-preparation.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const modelPricingFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/admin-model-pricing.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const PORT = Number(process.env.BILLING_E2E_API_PORT ?? 3102);
// Serve comparison fixtures behind the real BFF so Chromium verifies attachment headers and bytes.
const comparisonFixture = JSON.parse(
  await readFile(
    new URL(
      "../../../apps/web/src/public/assets/mocks/assessment-comparison.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
const comparisonPath =
  "/assessments/" +
  comparisonFixture.base.assessmentId +
  "/comparison/" +
  comparisonFixture.target.assessmentId;

function readAccount(token) {
  if (!accounts.has(token)) {
    accounts.set(token, {
      wallet: structuredClone(fixture.wallet),
      orders: [],
      idempotency: new Map(),
      ruleSetHistory: structuredClone(ruleSetFixture.clean),
    });
  }
  return accounts.get(token);
}

function send(response, status, payload) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

function success(response, data, status = 200) {
  send(response, status, { ok: true, data });
}

function problem(response, status, code) {
  send(response, status, {
    ok: false,
    problem: {
      type: "about:blank",
      status,
      code,
      titleKey: "problems.requestFailed.title",
      detailKey: "problems.requestFailed.detail",
      requiredAction: null,
      correlationId: "billing-release-gate-fixture",
      meta: {},
    },
  });
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function getToken(request) {
  return request.headers.authorization?.replace(/^Bearer\s+/i, "") ?? "";
}

function getRole(token) {
  if (
    token === "billing-e2e-admin" ||
    token === "billing-e2e-admin-error" ||
    token.startsWith(catalogFixtureAdminPrefix)
  ) {
    return "ADMIN";
  }
  if (token === "billing-e2e-customer") return "CUSTOMER";
  return null;
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://127.0.0.1:${PORT}`);
  const token = getToken(request);
  const role = getRole(token);
  if (
    url.pathname.startsWith("/admin/legal-rule-catalog") ||
    (token.startsWith(catalogFixtureAdminPrefix) &&
      (url.pathname === "/workspace/runtime-events" ||
        /^\/admin\/compliance-rule-sets\/preparations\/[^/]+\/activity$/.test(
          url.pathname,
        )))
  ) {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    if (
      await handleLegalRuleCatalog(request, response, url, readAccount(token), {
        success,
        problem,
        readJson,
      })
    )
      return;
  }

  if (request.method === "GET" && url.pathname === "/health") {
    return send(response, 200, { ok: true });
  }

  if (
    request.method === "GET" &&
    [comparisonPath, comparisonPath + "/export"].includes(url.pathname)
  ) {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    if (url.pathname === comparisonPath)
      return success(response, comparisonFixture);
    const contents = JSON.stringify(comparisonFixture);
    response.writeHead(200, {
      "content-type": "application/json",
      "content-disposition": 'attachment; filename="comparison.json"',
      "x-content-sha256": createHash("sha256").update(contents).digest("hex"),
    });
    return response.end(contents);
  }

  if (request.method === "GET" && url.pathname === "/auth/profile") {
    if (!role) return problem(response, 401, "AUTH_REQUIRED");
    return success(
      response,
      role === "ADMIN" ? fixture.profiles.admin : fixture.profiles.customer,
    );
  }

  if (request.method === "GET" && url.pathname === "/auth/sessions") {
    if (!role) return problem(response, 401, "AUTH_REQUIRED");
    return success(response, { sessions: [] });
  }

  if (request.method === "GET" && url.pathname === "/provider-credentials") {
    if (!role) return problem(response, 401, "AUTH_REQUIRED");
    return success(response, []);
  }

  if (
    url.pathname === "/admin/compliance-rule-sets" &&
    request.method === "GET"
  ) {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    return success(response, readAccount(token).ruleSetHistory);
  }
  if (
    url.pathname === "/admin/compliance-rule-sets/prepare" &&
    request.method === "POST"
  ) {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    const account = readAccount(token);
    if (account.ruleSetHistory.preparation.currentRun)
      return success(
        response,
        account.ruleSetHistory.preparation.currentRun,
        202,
      );
    const run = structuredClone(ruleSetFixture.queuedRun);
    account.ruleSetHistory = {
      ...ruleSetFixture.clean,
      preparation: {
        ...ruleSetFixture.clean.preparation,
        canStart: false,
        refusalReason: "PREPARATION_IN_PROGRESS",
        currentRun: run,
      },
      preparations: [{ ...run, ...ruleSetFixture.runDetails }],
    };
    return success(response, run, 202);
  }

  // Why: Provide a deterministic read-only upstream fixture for Playwright `/admin/pricing` E2E tests.
  // How: Enforce Admin RBAC and 503 error tokens, then filter `admin-model-pricing.json` by query params.
  // Invariants: Keeps `debitMode` at `OFF` and serves `GET` only.
  if (
    request.method === "GET" &&
    url.pathname === "/admin/billing/model-pricing"
  ) {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    if (token === "billing-e2e-admin-error") {
      return problem(response, 503, "BILLING_REPORT_UNAVAILABLE");
    }
    const provider =
      url.searchParams.get("provider")?.trim().toLowerCase() ?? "";
    const resolvedModel =
      url.searchParams.get("resolvedModel")?.trim().toLowerCase() ?? "";
    const scope = url.searchParams.get("scope")?.trim() ?? "";
    const status = url.searchParams.get("status")?.trim() ?? "";

    const matchesScopeKey = (
      normalizedScopeKey,
      rowProvider = null,
      rowModel = null,
    ) => {
      const p = (rowProvider ?? "").toLowerCase();
      const m = (rowModel ?? "").toLowerCase();
      const key = normalizedScopeKey.toLowerCase();
      const providerOk =
        !provider || p.includes(provider) || key.includes(provider);
      const modelOk =
        !resolvedModel ||
        m.includes(resolvedModel) ||
        key.includes(resolvedModel);
      return providerOk && modelOk;
    };

    return success(response, {
      ...modelPricingFixture,
      coverage: modelPricingFixture.coverage.filter((row) => {
        if (provider && !row.provider.toLowerCase().includes(provider))
          return false;
        if (
          resolvedModel &&
          !row.resolvedModel.toLowerCase().includes(resolvedModel)
        )
          return false;
        if (scope && (row.fallbackSource ?? row.resolvedScope) !== scope)
          return false;
        return true;
      }),
      assignments: modelPricingFixture.assignments.filter((item) => {
        if (scope && item.scope !== scope) return false;
        if (status && item.status !== status) return false;
        return matchesScopeKey(item.normalizedScopeKey);
      }),
      drafts: modelPricingFixture.drafts.filter((draft) => {
        if (scope && draft.scope !== scope) return false;
        return matchesScopeKey(
          draft.normalizedScopeKey,
          draft.provider,
          draft.resolvedModel,
        );
      }),
      snapshots: modelPricingFixture.snapshots.filter((snapshot) => {
        if (scope && snapshot.scope !== scope) return false;
        return matchesScopeKey(
          snapshot.normalizedScopeKey,
          snapshot.provider,
          snapshot.resolvedModel,
        );
      }),
    });
  }

  if (request.method === "GET" && url.pathname === "/admin/billing/export") {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    if (token === "billing-e2e-admin-error") {
      return problem(response, 503, "BILLING_REPORT_UNAVAILABLE");
    }
    const status = url.searchParams.get("status") ?? "ALL";
    const gateway = url.searchParams.get("gateway") ?? "ALL";
    const items = fixture.adminBilling.items.filter(
      (item) =>
        (status === "ALL" || item.reconciliationStatus === status) &&
        (gateway === "ALL" || item.provider === gateway),
    );
    return success(response, {
      period: normalizePeriod(url.searchParams.get("period")),
      items,
    });
  }

  if (request.method === "GET" && url.pathname === "/admin/billing") {
    if (role !== "ADMIN") return problem(response, 403, "RBAC_DENIED");
    if (token === "billing-e2e-admin-error") {
      return problem(response, 503, "BILLING_REPORT_UNAVAILABLE");
    }
    const status = url.searchParams.get("status") ?? "ALL";
    const gateway = url.searchParams.get("gateway") ?? "ALL";
    const page = positiveInteger(url.searchParams.get("page"), 1);
    const pageSize = Math.min(
      positiveInteger(url.searchParams.get("pageSize"), 20),
      100,
    );
    const filtered = fixture.adminBilling.items.filter(
      (item) =>
        (status === "ALL" || item.reconciliationStatus === status) &&
        (gateway === "ALL" || item.provider === gateway),
    );
    const start = (page - 1) * pageSize;
    return success(response, {
      ...fixture.adminBilling,
      period: normalizePeriod(url.searchParams.get("period")),
      items: filtered.slice(start, start + pageSize),
      page,
      pageSize,
      totalCount: filtered.length,
    });
  }

  if (request.method === "GET" && url.pathname === "/billing/wallet") {
    if (!role) return problem(response, 401, "AUTH_REQUIRED");
    return success(response, readAccount(token).wallet);
  }

  if (request.method === "GET" && url.pathname === "/billing/estimate") {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    const amountVnd =
      url.searchParams.get("amount_vnd") ?? fixture.estimate.amountVnd;
    return success(response, {
      ...fixture.estimate,
      amountVnd,
      creditUnits: amountVnd,
    });
  }

  if (request.method === "GET" && url.pathname === "/billing/history") {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    const page = positiveInteger(url.searchParams.get("page"), 1);
    const pageSize = Math.min(
      positiveInteger(url.searchParams.get("page_size"), 20),
      100,
    );
    const account = readAccount(token);
    const start = (page - 1) * pageSize;
    return success(response, {
      orders: account.orders.slice(start, start + pageSize),
      page,
      pageSize,
      totalCount: account.orders.length,
    });
  }

  if (request.method === "POST" && url.pathname === "/billing/orders") {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    const account = readAccount(token);
    const idempotencyKey = request.headers["idempotency-key"];
    if (!idempotencyKey)
      return problem(response, 400, "IDEMPOTENCY_KEY_REQUIRED");
    if (account.idempotency.has(idempotencyKey)) {
      return success(response, account.idempotency.get(idempotencyKey));
    }
    const input = await readJson(request);
    const orderNumber = account.orders.length + 1;
    const paymentCode = `LCSP-E2E-${orderNumber}`;
    const amountVnd = String(input.amount_vnd);
    // Keep new fixture orders within the same quote duration shown by the billing API.
    const createdAt = new Date();
    const order = {
      ...fixture.orderPrototype,
      id: `billing-order-e2e-${orderNumber}`,
      amountVnd,
      creditUnits: amountVnd,
      paymentCode,
      createdAt: createdAt.toISOString(),
      updatedAt: createdAt.toISOString(),
      expiresAt: new Date(
        createdAt.getTime() + fixture.estimate.expiresInHours * 3_600_000,
      ).toISOString(),
      paymentInstructions: {
        ...fixture.orderPrototype.paymentInstructions,
        paymentCode,
        amountVnd,
        transferContent: paymentCode,
      },
    };
    account.orders.unshift(order);
    account.idempotency.set(idempotencyKey, order);
    return success(response, order, 201);
  }

  const orderMatch = url.pathname.match(/^\/billing\/orders\/([^/]+)$/);
  if (request.method === "GET" && orderMatch) {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    const order = readAccount(token).orders.find(
      (item) => item.id === orderMatch[1],
    );
    return order
      ? success(response, order)
      : problem(response, 404, "BILLING_ORDER_NOT_FOUND");
  }

  if (request.method === "POST" && url.pathname === "/__test__/settle") {
    if (token !== "billing-e2e-customer")
      return problem(response, 403, "RBAC_DENIED");
    const { orderId } = await readJson(request);
    const account = readAccount(token);
    const order = account.orders.find((item) => item.id === orderId);
    if (!order) return problem(response, 404, "BILLING_ORDER_NOT_FOUND");
    if (order.status !== "CREDITED") {
      order.status = "CREDITED";
      order.creditedAt = new Date().toISOString();
      order.updatedAt = order.creditedAt;
      account.wallet.availableCredits = (
        BigInt(account.wallet.availableCredits) + BigInt(order.creditUnits)
      ).toString();
      account.wallet.totalCredits = account.wallet.availableCredits;
      account.wallet.version += 1;
    }
    return success(response, { orderId: order.id, status: order.status });
  }

  if (request.method === "POST" && url.pathname === "/__test__/reset") {
    if (role !== "CUSTOMER") return problem(response, 403, "RBAC_DENIED");
    accounts.delete(token);
    return success(response, { reset: true });
  }

  return problem(response, 404, "NOT_FOUND");
});

server.listen(PORT, "127.0.0.1");

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizePeriod(period) {
  return ["MTD", "7D", "30D", "90D"].includes(period) ? period : "MTD";
}
