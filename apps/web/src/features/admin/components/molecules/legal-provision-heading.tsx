import { useLegalSourceChunkPageQuery } from "@/lib/api/legal-source-queries";
import { formatLocator } from "../../utils/legal-rule-formatter";
import {
  formatLegalCitationText,
  reflowSourceText,
} from "../../utils/legal-source-text-reflow";

/**
 * Business purpose: Remove duplicated Vietnamese provision prefixes from source text before inline heading rendering.
 * Business rules:
 * - Only strip a leading marker that matches the current locator level (article, clause, or point).
 * - Preserve the full substantive wording and any subsequent lines intact.
 * Execution flow:
 * 1. Match the locator prefix (art-, cl-, or pt-) and strip the corresponding leading marker.
 * 2. Return trimmed text without altering inner content.
 * Failure cases:
 * - Unmatched prefixes or empty text return the trimmed input unchanged.
 * Side effects:
 * - None: pure string normalization.
 */
function stripProvisionPrefix(part: string, text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (part.startsWith("art-")) {
    return trimmed
      .replace(/^\s*Điều\s+\d+[a-zA-ZđĐ]?\s*[.:—\-–]?\s*/iu, "")
      .trim();
  }
  if (part.startsWith("cl-")) {
    return trimmed
      .replace(/^\s*(?:Khoản\s+\d+\s*[.:)\-—–]?\s*|\d+[.)]\s*)/iu, "")
      .trim();
  }
  if (part.startsWith("pt-")) {
    return trimmed
      .replace(
        /^\s*(?:Điểm\s+[a-zA-ZđĐ]+\s*[.:)\-—–]?\s*|[a-zA-ZđĐ]+[.)]\s*)/iu,
        "",
      )
      .trim();
  }
  return trimmed;
}

/**
 * Business purpose: Display exact legal hierarchy and its source wording for a rule.
 * Business rules:
 * - Prefer the immutable citation snapshot; only an exact locator/hash match may supply legacy metadata.
 * - Show complete ancestor lead-ins and the selected provision without assigning sibling text.
 * - Repair known PDF glyph gaps in displayed wording while preserving the pinned source and its hash.
 * Execution flow:
 * 1. Read the pinned hierarchy, or fetch an exact historical chunk when absent.
 * 2. Render article, clause and point headings in "Cấp x. Nội dung" format without repeating number/letter prefixes.
 * Failure cases:
 * - Missing metadata falls back to the known locator, never guessed legal wording.
 * Side effects:
 * - May read an authorized source chunk; never modifies source or rule data.
 */
export function LegalProvisionHeading({
  versionId,
  documentRowId,
  locator,
  title,
  digest,
  hierarchy,
  content,
}: {
  versionId: string;
  documentRowId: string;
  locator?: string;
  title?: string;
  digest?: string;
  hierarchy?: unknown;
  content?: string;
}) {
  const pinned =
    hierarchy && typeof hierarchy === "object" && !Array.isArray(hierarchy)
      ? (hierarchy as Record<string, unknown>)
      : undefined;
  const query = useLegalSourceChunkPageQuery({
    versionId,
    documentRowId: locator && !pinned ? documentRowId : "",
    locator,
    page: 1,
    pageSize: 1,
  });
  const chunk = query.isSuccess
    ? query.data.items.find(
        (item) =>
          item.locator === locator &&
          (!digest || item.contentSha256 === digest),
      )
    : undefined;
  const metadata = pinned ?? chunk?.hierarchy ?? {};
  // Repair glyph gaps before reflow so a PDF line break cannot be mistaken
  // for a gap inside a word. The original evidence and hash still come from the query.
  const articleTitle =
    typeof metadata.articleTitle === "string"
      ? formatLegalCitationText(metadata.articleTitle)
      : "";
  const articleLeadIn =
    typeof metadata.articleLeadIn === "string"
      ? formatLegalCitationText(metadata.articleLeadIn)
      : "";
  const clauseHeading =
    typeof metadata.clauseHeading === "string"
      ? formatLegalCitationText(metadata.clauseHeading)
      : "";
  const clauseLeadIn =
    typeof metadata.clauseLeadIn === "string"
      ? formatLegalCitationText(metadata.clauseLeadIn)
      : "";
  const pointHeading =
    typeof metadata.pointHeading === "string"
      ? formatLegalCitationText(metadata.pointHeading)
      : "";
  const parts = locator?.replace(/::part-\d+$/u, "").split("::") ?? [];
  // Display-only: the stored text keeps the PDF's hard line breaks, so join wrapped lines into readable paragraphs
  // here. The wording is unchanged and the chunk hash still refers to the stored text.
  const source = reflowSourceText(
    formatLegalCitationText(content ?? chunk?.content ?? ""),
  );
  const clauseBody = clauseHeading.replace(/^\s*\d+[.)]\s*/u, "").trim();
  const remainingLeadIn =
    clauseBody && clauseLeadIn.trim().startsWith(clauseBody)
      ? clauseLeadIn.trim().slice(clauseBody.length).trim()
      : clauseLeadIn;
  const hasPoint = parts.some((value) => value.startsWith("pt-"));
  return (
    <div className="space-y-1 wrap-break-word">
      {parts.map((part, index) => {
        const isLast = index === parts.length - 1;
        // Render each hierarchy level as "Điều x. Nội dung" / "Khoản y. Nội dung" / "Điểm z. Nội dung"
        // by stripping duplicated leading markers from persisted headings or chunk text.
        if (part.startsWith("art-")) {
          const cleanTitle = stripProvisionPrefix(part, articleTitle);
          const inlineBody =
            cleanTitle || (isLast ? stripProvisionPrefix(part, source) : "");
          return (
            <div key={part} className={index ? "pl-3 space-y-1" : "space-y-1"}>
              <p className="text-sm font-semibold text-primary">
                {formatLocator(part)}
                {inlineBody ? `. ${inlineBody}` : null}
              </p>
              {articleLeadIn && parts.length > 1 ? (
                <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">
                  {reflowSourceText(articleLeadIn)}
                </p>
              ) : null}
              {isLast && cleanTitle && source ? (
                <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">
                  {source}
                </p>
              ) : null}
            </div>
          );
        }
        if (part.startsWith("cl-")) {
          const rawBody = hasPoint
            ? [clauseHeading, remainingLeadIn].filter(Boolean).join("\n")
            : isLast
              ? source || clauseHeading
              : "";
          const inlineBody = reflowSourceText(
            stripProvisionPrefix(part, rawBody),
          );
          return (
            <div key={part} className={index ? "pl-3 space-y-1" : "space-y-1"}>
              <p className="whitespace-pre-wrap wrap-break-word text-sm">
                <span className="font-medium">
                  {formatLocator(part)}
                  {inlineBody ? ". " : null}
                </span>
                {inlineBody ? (
                  <span className="text-muted-foreground">{inlineBody}</span>
                ) : null}
              </p>
            </div>
          );
        }
        if (part.startsWith("pt-")) {
          const rawBody = isLast ? source || pointHeading : "";
          const inlineBody = reflowSourceText(
            stripProvisionPrefix(part, rawBody),
          );
          return (
            <div key={part} className={index ? "pl-3 space-y-1" : "space-y-1"}>
              <p className="whitespace-pre-wrap wrap-break-word text-sm">
                <span className="font-medium">
                  {formatLocator(part)}
                  {inlineBody ? ". " : null}
                </span>
                {inlineBody ? (
                  <span className="text-muted-foreground">{inlineBody}</span>
                ) : null}
              </p>
            </div>
          );
        }
        return (
          <div key={part} className={index ? "pl-3 space-y-1" : "space-y-1"}>
            <p
              className={
                index
                  ? "text-sm font-medium"
                  : "text-sm font-semibold text-primary"
              }
            >
              {formatLocator(part)}
            </p>
            {isLast && source ? (
              <p className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground">
                {source}
              </p>
            ) : null}
          </div>
        );
      })}
      {title ? (
        <p className="whitespace-pre-wrap wrap-break-word font-medium">
          {title}
        </p>
      ) : null}
    </div>
  );
}
