import type { z } from "zod";
import type {
  billingNavigationSchema,
  billingFiltersSchema,
} from "../schemas/admin-billing.schema";
export type BillingNavigation = z.infer<typeof billingNavigationSchema>;
export type BillingFilters = z.infer<typeof billingFiltersSchema>;
export type BillingFiltersDialogProps = {
  open: boolean;
  values: BillingFilters;
  onClose: () => void;
  onApply: (values: BillingFilters) => void;
};
