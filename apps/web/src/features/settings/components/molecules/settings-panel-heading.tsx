import type { SettingsPanelHeadingProps } from "../../types/settings-page.types";

// Give each pane a visible title independent of the navigation, including in the mobile modal.
export function SettingsPanelHeading({
  title,
  description,
}: SettingsPanelHeadingProps) {
  return (
    <header className="space-y-1.5 border-b border-border pb-4">
      <h2 className="text-2xl font-semibold tracking-tight text-foreground">
        {title}
      </h2>
      <p className="text-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
    </header>
  );
}
