import { useId, type ReactNode } from "react";

// A shared heading and a single two-cell grid give both versions the same start for every section.
export function ComparisonDetailRow({
  title,
  before,
  after,
  beforeLabel,
  afterLabel,
}: {
  title: string;
  before: ReactNode;
  after: ReactNode;
  beforeLabel: string;
  afterLabel: string;
}) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="border-t">
      <h4
        id={heading}
        className="bg-muted/40 px-3 py-2 text-sm font-semibold sm:px-4"
      >
        {title}
      </h4>
      <div className="grid grid-cols-2 divide-x text-sm">
        <div
          role="group"
          aria-label={beforeLabel}
          className="min-w-0 p-3 wrap-anywhere sm:p-4"
        >
          {before}
        </div>
        <div
          role="group"
          aria-label={afterLabel}
          className="min-w-0 p-3 wrap-anywhere sm:p-4"
        >
          {after}
        </div>
      </div>
    </section>
  );
}
