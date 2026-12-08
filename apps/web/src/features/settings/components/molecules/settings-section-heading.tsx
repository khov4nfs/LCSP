import type { SettingsSectionHeadingProps } from "../../types/settings-page.types";

// Align the settings icon, title and help copy while allowing long translations to wrap.
export function SettingsSectionHeading({
  id,
  icon,
  title,
  description,
}: SettingsSectionHeadingProps) {
  return (
    <div className="flex items-start gap-3">
      <span
        aria-hidden="true"
        className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary [&>svg]:size-4"
      >
        {icon}
      </span>
      <div className="min-w-0 space-y-1">
        <h3 id={id} className="text-base font-semibold text-foreground">
          {title}
        </h3>
        {description ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  );
}
