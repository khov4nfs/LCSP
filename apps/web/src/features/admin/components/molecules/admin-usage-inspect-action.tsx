import { EyeIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { formatUsageDateTime } from "@/features/billing/utils/customer-usage";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type { UsageInspectActionProps } from "../../types/admin-usage.types";
import { usageMessage } from "./admin-usage-chart";

// Both responsive views share one accessible, icon-only inspection action and the same selected record.
export function AdminUsageInspectAction({ item, onInspect }: UsageInspectActionProps) {
  return <Tooltip>
    <TooltipTrigger render={<ActionButton icon={EyeIcon} variant="ghost" size="icon" className="size-10 p-0" onClick={() => onInspect(item)} aria-label={`${usageMessage("details")} ${item.model} ${formatUsageDateTime(item.occurredAt, getAppLocaleSnapshot())}`} />} />
    <TooltipContent>{usageMessage("details")}</TooltipContent>
  </Tooltip>;
}
