import { z } from "zod";
import {
  BILLING_ADMIN_PERIODS,
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_GATEWAYS,
} from "@lcsp/contracts/billing";
import { BILLING_ADMIN_VIEWS } from "../config/billing-admin.config";

// Each field restores independently; malformed bookmarks cannot leak invalid API filters.
export const billingNavigationSchema = z.object({
  view: z.enum(BILLING_ADMIN_VIEWS).catch(BILLING_ADMIN_VIEWS.overview),
  period: z.enum(BILLING_ADMIN_PERIODS).catch(BILLING_ADMIN_PERIODS.mtd),
  status: z
    .enum(BILLING_ADMIN_PAYMENT_FILTERS)
    .catch(BILLING_ADMIN_PAYMENT_FILTERS.all),
  gateway: z.enum(BILLING_ADMIN_GATEWAYS).catch(BILLING_ADMIN_GATEWAYS.all),
  page: z.coerce.number().int().safe().min(1).max(1000000).catch(1),
  search: z.string().trim().max(200).catch(""),
});
export const billingFiltersSchema = z.object({
  status: z.enum(BILLING_ADMIN_PAYMENT_FILTERS),
  gateway: z.enum(BILLING_ADMIN_GATEWAYS),
  search: z.string().trim().max(200),
});
