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
    // Keep dates labeled in each row so they remain clear when columns collapse.
    <li className="flex flex-col gap-3 px-3 py-3 text-sm @2xl:flex-row @2xl:items-center @2xl:gap-4 @md:px-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2 @2xl:flex-1">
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
      <dl className="grid grid-cols-2 gap-2 @2xl:flex-2 @2xl:gap-4">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">
            {t("pages.workspace.settingsHub.labels.createdAt")}
          </dt>
          <dd className="mt-0.5">
            <time dateTime={session.created_at}>
              {formatDateTime(session.created_at, locale)}
            </time>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">
            {t("pages.workspace.settingsHub.sessions.expiresAt")}
          </dt>
          <dd className="mt-0.5">
            <time dateTime={session.expires_at}>
              {formatDateTime(session.expires_at, locale)}
            </time>
          </dd>
        </div>
      </dl>
      <div className="empty:hidden @2xl:flex @2xl:min-w-24 @2xl:justify-end @2xl:empty:flex">
        {!session.is_current ? (
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={disabled}
            onClick={() => onRevoke(session.id)}
          >
            {t("pages.workspace.settingsHub.actions.revoke")}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
