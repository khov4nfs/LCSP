import Link from "next/link";
import type { LegalReferenceLink } from "../../types/selectable-rule-list.types";

export function RuleLegalReferences({ references, fallback }: {
  references?: readonly LegalReferenceLink[];
  fallback?: string;
}) {
  if (!references?.length) return fallback;
  // A new tab preserves the selection or live progress screen while reading the source.
  return references.map(({ label, href }) =>
    href ? <Link key={href} href={href} target="_blank" rel="noopener noreferrer" className="block wrap-break-word text-primary underline underline-offset-4">{label}</Link>
      : <span key={label} className="block wrap-break-word">{label}</span>,
  );
}
