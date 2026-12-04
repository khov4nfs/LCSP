import type { ComponentProps } from "react";
import type { LucideIcon } from "lucide-react";
import type { Button } from "@/components/ui/button";

// Callers supply confirmed request state; this primitive never performs a domain action.
export type ActionButtonProps = ComponentProps<typeof Button> & {
  icon: LucideIcon;
  busy?: boolean;
  complete?: boolean;
  busyLabel?: string;
};
