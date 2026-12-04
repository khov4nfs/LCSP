import {
  AlertTriangleIcon,
  GlobeIcon,
  LayersIcon,
  TargetIcon,
} from "lucide-react";
import {
  MODEL_PRICING_SCOPES,
  type ModelPricingScope,
} from "@lcsp/contracts/billing";
import { Badge } from "@/components/ui/badge";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PRICING_SCOPE_LABEL_KEYS } from "../../config/admin-pricing.config";

type PricingScopeBadgeProps = {
  scope: ModelPricingScope | null;
  className?: string;
};

/**
 * Business purpose: Identify the tariff authority behind a displayed price or explicitly report missing coverage.
 * Business rules: Labels use canonical scopes; a null scope is always a coverage gap.
 * Execution flow: 1. Resolve the scope label. 2. Pair it with a recognizable state treatment.
 * Failure cases: Missing coverage remains an explicit warning instead of an invented fallback.
 * Side effects: Pure presentation of the supplied scope.
 */
export function PricingScopeBadge({
  scope,
  className,
}: PricingScopeBadgeProps) {
  if (scope === null) {
    return (
      <Badge
        variant="destructive"
        className={cn(
          "rounded-sm border border-admin-danger-border bg-admin-danger-surface text-admin-danger-foreground",
          className,
        )}
      >
        <AlertTriangleIcon aria-hidden="true" />
        <span>
          {resolveAppMessage("pages.admin.pricing.labels.coverageGap")}
        </span>
      </Badge>
    );
  }

  const label = resolveAppMessage(PRICING_SCOPE_LABEL_KEYS[scope]);

  if (scope === MODEL_PRICING_SCOPES.exactModel) {
    // Small green text failed AA against the success tint; use theme ink while retaining the scope label and target glyph.
    return (
      <Badge
        variant="outline"
        className={cn(
          "rounded-sm border-admin-status-active-border bg-admin-status-active-surface text-foreground",
          className,
        )}
      >
        <TargetIcon aria-hidden="true" />
        <span>{label}</span>
      </Badge>
    );
  }

  if (scope === MODEL_PRICING_SCOPES.providerDefault) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "rounded-sm border-admin-warning-border bg-admin-warning-surface text-admin-warning-foreground",
          className,
        )}
      >
        <LayersIcon aria-hidden="true" />
        <span>{label}</span>
      </Badge>
    );
  }

  return (
    <Badge
      variant="secondary"
      className={cn("rounded-sm border border-border", className)}
    >
      <GlobeIcon aria-hidden="true" />
      <span>{label}</span>
    </Badge>
  );
}
