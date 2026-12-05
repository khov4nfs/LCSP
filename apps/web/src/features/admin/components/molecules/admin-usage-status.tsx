import { MODEL_ATTEMPT_STATUSES } from "@lcsp/contracts/billing";
import { StatusBadge, STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import type { UsageStatusProps } from "../../types/admin-usage.types";
import { usageMessage } from "./admin-usage-chart";

/**
 * Business purpose: Make recorded attempt results distinguishable without reading technical metadata.
 * Business rules:
 * - Completed, failed and unresolved observations use the shared semantic status tones; unknown is neutral.
 * Execution flow: 1. Read the recorded status. 2. Select its tone. 3. Render its localized label.
 * Failure cases:
 * - Missing status displays unknown rather than success.
 * Side effects:
 * - Presentation only; never changes invocation or billing state.
 */
export function AdminUsageStatus({ status }: UsageStatusProps) {
  const tone = status === MODEL_ATTEMPT_STATUSES.COMPLETED ? STATUS_BADGE_TONES.success
    : status === MODEL_ATTEMPT_STATUSES.FAILED ? STATUS_BADGE_TONES.danger
      : status === MODEL_ATTEMPT_STATUSES.STARTED || status === MODEL_ATTEMPT_STATUSES.OUTCOME_UNKNOWN ? STATUS_BADGE_TONES.warning
        : STATUS_BADGE_TONES.neutral;
  return <StatusBadge tone={tone} showDot>{usageMessage(status ?? "UNKNOWN")}</StatusBadge>;
}
