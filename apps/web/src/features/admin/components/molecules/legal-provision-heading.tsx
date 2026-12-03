import { useLegalSourceChunkPageQuery } from "@/lib/api/legal-source-queries";
import { formatLocator } from "../../utils/legal-rule-formatter";

/**
 * Business purpose: Display exact legal hierarchy and its source wording for a rule.
 * Business rules:
 * - Prefer the immutable citation snapshot; only an exact locator/hash match may supply legacy metadata.
 * - Show complete ancestor lead-ins and the selected provision without assigning sibling text.
 * Execution flow:
 * 1. Read the pinned hierarchy, or fetch an exact historical chunk when absent.
 * 2. Render article, clause and point headings and available source text in order.
 * Failure cases:
 * - Missing metadata falls back to the known locator, never guessed legal wording.
 * Side effects:
 * - May read an authorized source chunk; never modifies source or rule data.
 */
export function LegalProvisionHeading({ versionId, documentRowId, locator, title, digest, hierarchy, content }: {
  versionId: string;
  documentRowId: string;
  locator?: string;
  title?: string;
  digest?: string;
  hierarchy?: unknown;
  content?: string;
}) {
  const pinned = hierarchy && typeof hierarchy === "object" && !Array.isArray(hierarchy)
    ? hierarchy as Record<string, unknown> : undefined;
  const query = useLegalSourceChunkPageQuery({
    versionId,
    documentRowId: locator && !pinned ? documentRowId : "",
    locator,
    page: 1,
    pageSize: 1,
  });
  const chunk = query.isSuccess ? query.data.items.find((item) =>
    item.locator === locator && (!digest || item.contentSha256 === digest)
  ) : undefined;
  const metadata = pinned ?? chunk?.hierarchy ?? {};
  const articleTitle = typeof metadata.articleTitle === "string" ? metadata.articleTitle : "";
  const articleLeadIn = typeof metadata.articleLeadIn === "string" ? metadata.articleLeadIn : "";
  const clauseHeading = typeof metadata.clauseHeading === "string" ? metadata.clauseHeading : "";
  const clauseLeadIn = typeof metadata.clauseLeadIn === "string" ? metadata.clauseLeadIn : "";
  const pointHeading = typeof metadata.pointHeading === "string" ? metadata.pointHeading : "";
  const parts = locator?.replace(/::part-\d+$/u, "").split("::") ?? [];
  const source = content ?? chunk?.content ?? "";
  const clauseBody = clauseHeading.replace(/^\s*\d+[.)]\s*/u, "").trim();
  const remainingLeadIn = clauseBody && clauseLeadIn.trim().startsWith(clauseBody)
    ? clauseLeadIn.trim().slice(clauseBody.length).trim() : clauseLeadIn;
  return (
    <div className="space-y-1 wrap-break-word">
      {parts.map((part, index) => (
        <div key={part} className={index ? "pl-3 space-y-1" : "space-y-1"}>
          <p className={index ? "text-sm font-medium" : "text-sm font-semibold text-primary"}>
            {formatLocator(part)}
            {part.startsWith("art-") && articleTitle.trim() ? ` — ${articleTitle}` : null}
          </p>
          {part.startsWith("art-") && articleLeadIn && parts.length > 1 ? (
            <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">{articleLeadIn}</p>
          ) : null}
          {part.startsWith("cl-") && parts.some((value) => value.startsWith("pt-")) ? (
            <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">{[clauseHeading, remainingLeadIn].filter(Boolean).join("\n")}</p>
          ) : null}
          {index === parts.length - 1 && (source || pointHeading) ? (
            <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">{source || pointHeading}</p>
          ) : null}
        </div>
      ))}
      {title ? <p className="whitespace-pre-wrap wrap-break-word font-medium">{title}</p> : null}
    </div>
  );
}
