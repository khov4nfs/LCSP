import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { SessionSettingsRowProps } from "../../types/session-settings.types";
import { formatDateTime } from "../../utils/settings-page.utils";

export function SessionSettingsRow({
  session,
  locale,
  disabled,
  onRevoke,
}: SessionSettingsRowProps) {
  const t = (key: MessageKey) => resolveMessage(locale, key);
  return (
    <li className="grid grid-cols-1 items-center gap-3 px-5 py-4 text-sm sm:grid-cols-[1.4fr_1fr_1fr_auto] sm:gap-4">
      <div className="min-w-0 space-y-1.5">
        <p className="font-medium text-foreground">
          {t("pages.workspace.settingsHub.sessions.webSession")}
        </p>
        {session.is_current ? (
          <Badge
            variant="secondary"
            className="border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
          >
            {t("pages.workspace.settingsHub.states.currentSession")}
          </Badge>
        ) : null}
      </div>
      <div className="text-muted-foreground">
        {formatDateTime(session.created_at, locale)}
      </div>
      <div className="text-muted-foreground">
        {formatDateTime(session.expires_at, locale)}
      </div>
      <div className="sm:flex sm:min-w-[104px] sm:justify-end">
        {session.is_current ? (
          <span className="text-xs text-muted-foreground">
            {t("pages.workspace.settingsHub.states.currentSession")}
          </span>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 min-w-[120px] rounded-[7px] border-border bg-background px-4 text-sm font-medium shadow-xs hover:bg-muted/40"
            disabled={disabled}
            onClick={() => onRevoke(session.id)}
          >
            {t("pages.workspace.settingsHub.actions.revoke")}
          </Button>
        )}
      </div>
    </li>
  );
}
