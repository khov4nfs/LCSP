import { cn } from "@/lib/utils";
import { Loader2Icon } from "lucide-react";
import { resolveAppMessage } from "@/lib/i18n";

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      // Provide localized default loading label before prop spread so explicit aria-label callers still override.
      aria-label={resolveAppMessage("common.ui.loading")}
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
